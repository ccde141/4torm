import { listWorkshopDispatches, type CycloneDispatch } from '../../../engine/cyclone/dispatch-store.js';
import { loadRoom } from '../../../engine/cyclone/room-store.js';
import { loadSeat } from '../../../engine/cyclone/seat-store.js';
import { loadSupervisor } from '../../../engine/cyclone/supervisor-store.js';
import { listWorkshops } from '../../../engine/cyclone/workshop-store.js';
import { readSeatEvents } from '../../../engine/cyclone/seat-event-journal.js';
import { mergeContactSnapshots } from './contact-snapshot.js';
import type { FeatureOperationHandler, OperationIdentity } from '../../../engine/collaboration/contracts.js';
import type { ProbeItem } from '../../../shared/probes/public.js';
import { pendingInputFingerprint } from '../domain/pending-input.js';
import type { CycloneRunRepository } from '../infrastructure/run-repository.js';
import type {
  CycloneExecutionPort,
  CycloneExecutionSnapshot,
  CycloneOperationSnapshot,
  CycloneRunObservationPort,
  CycloneRunSnapshot,
  CycloneRuntimeSource,
} from '../domain/operation-snapshot.js';

const PENDING_INPUT_CLOSED = { status: 'aborted', errorCode: 'CYCLONE_PENDING_INPUT_CLOSED',
  errorMessage: '原挂起问题已失效，未找到与之关联的答复接续运行。' } as const;

export function createCycloneRuntimeSource(
  dataDir: string,
  executions: CycloneExecutionPort,
  runs?: CycloneRunObservationPort,
): CycloneRuntimeSource {
  return { snapshots: () => readSnapshots(dataDir, executions, runs) };
}

export function createCycloneOperationLookup(dataDir: string, executions: CycloneExecutionPort,
  runs: Pick<CycloneRunRepository, 'get' | 'subscribe' | 'continuation' | 'latest'>): FeatureOperationHandler {
  return {
    subscribe: (identity, listener) => runs.subscribe(identity.operationId, identity.runId, listener),
    async inspect(identity) {
      const record = await runs.get(identity.operationId, identity.runId);
      if (record?.pendingInput) return inspectContinuation(dataDir, identity, record, runs);
      if (record && record.status !== 'running') {
        const fact = operationFact(identity, record);
        return await hasCurrentQuestion(dataDir, record, runs)
          ? { ...fact, status: 'waiting', waitingReason: '等待人类回答' } : fact;
      }
      const active = executions.list().find(item => item.operationId === identity.operationId && item.runId === identity.runId);
      if (active) return { operationId: identity.operationId, runId: identity.runId, title: active.targetId,
        status: 'running', phase: active.phase, updatedAt: active.startedAt };
      return record ? operationFact(identity, record) : null;
    },
  };
}

async function inspectContinuation(dataDir: string, identity: OperationIdentity, original: CycloneRunSnapshot,
  runs: Pick<CycloneRunRepository, 'continuation'>): Promise<ProbeItem> {
  let chain = await runs.continuation(identity.operationId, identity.runId);
  for (;;) {
    const record = chain.at(-1) ?? original;
    const fact = operationFact(identity, record);
    if (record.status === 'running' || (record.status === 'completed' && !record.pendingInput)) return fact;
    const awaiting = record.pendingInput ?? [...chain].reverse().find(item => item.pendingInput)?.pendingInput;
    if (await hasCurrentQuestion(dataDir, record, undefined, awaiting)) {
      return { ...fact, status: 'waiting', waitingReason: record.runId === identity.runId
        ? '等待人类回答' : `接续运行 ${record.runId} 等待人类回答` };
    }
    const latest = await runs.continuation(identity.operationId, identity.runId);
    if (latest.at(-1)?.runId !== chain.at(-1)?.runId || latest.at(-1)?.status !== chain.at(-1)?.status) {
      chain = latest;
      continue;
    }
    return record.pendingInput ? { ...fact, ...PENDING_INPUT_CLOSED } : fact;
  }
}

function operationFact(identity: OperationIdentity, record: CycloneRunSnapshot): ProbeItem {
  return { operationId: identity.operationId, runId: identity.runId, title: record.targetId,
    status: record.status, phase: record.phase, updatedAt: record.updatedAt,
    ...(record.error ? { errorMessage: record.error } : {}),
    ...(record.runId === identity.runId ? {} : { resultSummary: `本次工作的答复接续运行：${record.runId}` }) };
}

async function readPendingInput(dataDir: string, record: CycloneRunSnapshot): Promise<string | undefined> {
  if (record.targetKind === 'supervisor') return pendingInputFingerprint(await loadSupervisor(dataDir, record.workshopId));
  if (record.targetKind === 'seat') return pendingInputFingerprint(await loadSeat(dataDir, record.workshopId, record.targetId));
}

async function hasCurrentQuestion(dataDir: string, record: CycloneRunSnapshot,
  runs?: Pick<CycloneRunObservationPort, 'latest'>, expected = record.pendingInput): Promise<boolean> {
  if (expected) return expected === await readPendingInput(dataDir, record);
  // Older supervisor records lack a fingerprint. Only the latest chat can own that pending question.
  return record.targetKind === 'supervisor' && record.status === 'completed'
    && (record.phase === 'supervisor-chat' || record.phase === 'supervisor-resume')
    && (await runs?.latest(record.operationId))?.runId === record.runId
    && Boolean(await readPendingInput(dataDir, record));
}

async function readSnapshots(
  dataDir: string,
  executions: CycloneExecutionPort,
  runs?: CycloneRunObservationPort,
): Promise<CycloneOperationSnapshot[]> {
  const workshops = await listWorkshops(dataDir);
  const live = executions.list();
  const recorded = runs ? await runs.list() : [];
  const groups = await Promise.all(workshops.map(async workshop => {
    const dispatches = await listWorkshopDispatches(dataDir, workshop.id);
    const contacts = await readSeatEvents(dataDir, workshop.id);
    const liveRuns = live.filter(item => item.workshopId === workshop.id);
    const terminalRuns = recorded.filter(item =>
      item.workshopId === workshop.id && item.status !== 'running'
      && !liveRuns.some(active => active.operationId === item.operationId));
    const active = dispatches.some(item => isActive(item)) || liveRuns.length > 0
      || contacts.some(item => item.status === 'running');
    const times = [...dispatches.map(item => item.updatedAt), ...terminalRuns.map(item => item.updatedAt),
      ...contacts.map(item => item.updatedAt)];
    const updatedAt = times.reduce((latest, item) => item > latest ? item : latest, workshop.updatedAt);
    const parent: CycloneOperationSnapshot = {
      operationId: workshop.id, title: workshop.title,
      status: active ? 'running' : 'idle', updatedAt,
    };
    const realtime = await Promise.all(liveRuns.map(item => toExecutionSnapshot(dataDir, item)));
    const terminal = await Promise.all(terminalRuns.map(item => toRunSnapshot(dataDir, item, runs)));
    return [parent, ...mergeContactSnapshots([...realtime, ...terminal], contacts),
      ...dispatches.map(toDispatchSnapshot)];
  }));
  return groups.flat();
}

async function toRunSnapshot(
  dataDir: string,
  item: CycloneRunSnapshot,
  runs?: CycloneRunObservationPort,
): Promise<CycloneOperationSnapshot> {
  const base = await toExecutionSnapshot(dataDir, item);
  const fact = {
    ...base, status: item.status, updatedAt: item.updatedAt,
    ...(item.error ? { errorMessage: item.error } : {}),
  };
  if (await hasCurrentQuestion(dataDir, item, runs)) {
    return { ...fact, status: 'waiting', waitingReason: '等待人类回答' };
  }
  return item.pendingInput ? { ...fact, ...PENDING_INPUT_CLOSED } : fact;
}

async function toExecutionSnapshot(
  dataDir: string,
  item: CycloneExecutionSnapshot,
): Promise<CycloneOperationSnapshot> {
  const entity = item.targetKind === 'supervisor'
    ? await loadSupervisor(dataDir, item.workshopId)
    : item.targetKind === 'seat'
    ? await loadSeat(dataDir, item.workshopId, item.targetId)
    : await loadRoom(dataDir, item.workshopId, item.targetId);
  const kind = item.targetKind === 'supervisor' ? '主管' : item.targetKind === 'seat' ? '工位' : '群聊';
  return {
    operationId: item.operationId,
    parentOperationId: item.workshopId,
    title: `${kind}「${entity?.title ?? item.targetId}」`,
    status: 'running',
    phase: item.phase,
    runId: item.runId,
    ...(item.agentId ? { agentId: item.agentId } : {}),
    updatedAt: item.startedAt,
  };
}

function toDispatchSnapshot(item: CycloneDispatch): CycloneOperationSnapshot {
  const status = item.status === 'awaiting_human' ? 'waiting' : item.status;
  return {
    operationId: `dispatch:${item.id}`, parentOperationId: item.workshopId,
    title: `派发至${item.targetSeatTitle}`, status, phase: 'dispatch',
    updatedAt: item.updatedAt,
    ...(item.status === 'awaiting_human' ? { waitingReason: '等待工位补充信息' } : {}),
    ...(item.status === 'failed' ? {
      errorCode: item.errorCode || 'CYCLONE_DISPATCH_FAILED',
      errorMessage: item.error || '气旋派发失败',
    } : {}),
  };
}

function isActive(item: CycloneDispatch): boolean {
  return item.status === 'queued' || item.status === 'running' || item.status === 'awaiting_human';
}
