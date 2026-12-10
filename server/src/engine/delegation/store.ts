import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteFile } from '../shared/atomic-io.js';
import { frameworkError, type FrameworkErrorKind } from '../shared/framework-error.js';
import { delegationHandoffStatuses, delegationReportKinds, delegationStatuses, isDelegationOwner, isSessionDelegationOwner,
  type DelegationRecord, type DelegationStatus } from './types.js';

export interface StoredDelegation extends DelegationRecord {
  readonly version: 1;
  readonly requestId?: string;
  readonly initialActions?: readonly string[] | null;
  readonly resumeStatus?: Exclude<DelegationStatus, 'paused' | 'completed' | 'running'>;
}

const delegationIdPattern = /^d-[0-9a-f]{64}$/;
const queues = new Map<string, Promise<unknown>>();

export function delegationError(code: string, kind: FrameworkErrorKind, message: string, cause?: unknown) {
  return frameworkError({ code, kind, message, source: 'delegation', retryable: false }, { cause });
}

export function missingDelegation() {
  return delegationError('DELEGATION_NOT_FOUND', 'not_found', '找不到委托');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isEntry(value: unknown, record: StoredDelegation): value is Record<string, unknown> & { revision: number } {
  return isObject(value) && isString(value.id) && isString(value.createdAt)
    && isRevision(value.generation) && value.generation > 0 && value.generation <= record.generation
    && isRevision(value.revision) && value.revision > 0 && value.revision <= record.revision;
}

function isReceiptList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isString);
}

function isHandoff(value: unknown, revision: number): boolean {
  if (!isObject(value) || !isString(value.handoffId)
    || !isRevision(value.revision) || value.revision === 0 || value.revision > revision
    || !isString(value.createdAt) || !isString(value.updatedAt)
    || !isObject(value.source) || !isString(value.source.feature) || !isString(value.source.receiptId)
    || !isString(value.source.revision) || (value.source.artifactId !== undefined && !isString(value.source.artifactId))
    || !isObject(value.target) || !isString(value.target.feature) || !isString(value.target.resourceId)
    || value.source.feature === value.target.feature || !delegationHandoffStatuses.some(status => status === value.status)
    || (value.receiptId !== undefined && !isString(value.receiptId))
    || (value.message !== undefined && !isString(value.message))) return false;
  const operation = value.operation;
  if (operation !== undefined && (!isObject(operation) || !isString(operation.operationId) || !isString(operation.runId))) return false;
  if (value.startRejectionCode !== undefined) return isString(value.startRejectionCode) && value.status === 'failed'
    && operation === undefined && value.receiptId === undefined && isString(value.message);
  if (value.status === 'reserved') return operation === undefined && value.receiptId === undefined;
  if (value.status === 'running') return operation !== undefined && value.receiptId === undefined;
  if (value.status === 'completed') return operation !== undefined && isString(value.receiptId);
  return value.receiptId === undefined || operation !== undefined;
}

function parseRecord(raw: string, id: string): StoredDelegation {
  const record = JSON.parse(raw) as StoredDelegation;
  if (!isObject(record) || record.version !== 1 || record.id !== id
    || !isDelegationOwner(record.owner) || (record.initiator !== undefined && !isDelegationOwner(record.initiator))
    || !isString(record.feature) || !isString(record.objective)
    || (record.access !== undefined && record.access !== 'inspect' && record.access !== 'configure' && record.access !== 'organize')
    || (record.resourceId !== undefined && !isString(record.resourceId))
    || (record.access === 'configure' && record.resourceId === undefined)
    || (record.selectedResourceId !== undefined && (record.access !== 'organize' || record.resourceId !== undefined
      || !isString(record.selectedResourceId)))
    || (record.resourceCreationPending !== undefined && (record.resourceCreationPending !== true
      || record.access !== 'organize' || record.resourceId !== undefined || record.selectedResourceId !== undefined))
    || (record.actions !== undefined && !isReceiptList(record.actions))
    || (record.initialActions != null && !isReceiptList(record.initialActions))
    || (record.allowAdminister !== undefined && (record.allowAdminister !== true
      || (record.access !== 'configure' && record.access !== 'organize')))
    || !isString(record.createdAt) || !isString(record.updatedAt)
    || !isRevision(record.revision) || record.revision === 0
    || (record.callerModelKey !== undefined && !isString(record.callerModelKey))
    || (record.modelFallback !== undefined && (!isObject(record.modelFallback)
      || !isString(record.modelFallback.configuredModel) || !isString(record.modelFallback.callerModelKey)))
    || (record.contextBaseRevision !== undefined && (!isRevision(record.contextBaseRevision) || record.contextBaseRevision > record.revision))
    || (record.contextSummary !== undefined && (record.contextBaseRevision === undefined || !isObject(record.contextSummary)
      || !isString(record.contextSummary.summary)
      || (record.contextSummary.nextStep !== undefined && !isString(record.contextSummary.nextStep))))
    || !isRevision(record.generation) || record.generation === 0
    || !isRevision(record.acknowledgedRevision) || record.acknowledgedRevision > record.revision
    || !delegationStatuses.includes(record.status)
    || (record.acceptance !== undefined && (record.status !== 'completed' || !isObject(record.acceptance)
      || !isString(record.acceptance.timestamp) || !Number.isFinite(Date.parse(record.acceptance.timestamp))
      || !isRevision(record.acceptance.revision) || record.acceptance.revision < 2 || record.acceptance.revision > record.revision))
    || (record.requestId !== undefined && !isString(record.requestId))
    || (record.status === 'paused'
      ? !(['queued', 'waiting', 'question', 'delivery', 'failed'] as const).some(status => status === record.resumeStatus)
      : record.resumeStatus !== undefined)
    || !Array.isArray(record.commands) || !record.commands.every(entry => isEntry(entry, record) && isString(entry.text)
      && (entry.requestId === undefined || isString(entry.requestId))
      && (entry.allowExecution === undefined || entry.allowExecution === true)
      && (entry.allowAdminister === undefined || entry.allowAdminister === true)
      && (entry.contextMode === undefined || ['keep', 'refresh', 'clear'].includes(String(entry.contextMode))))
    || !Array.isArray(record.reports) || !record.reports.every(entry => isEntry(entry, record) && isString(entry.text)
      && delegationReportKinds.some(kind => kind === entry.kind) && isReceiptList(entry.receiptIds)
      && (entry.sender === undefined || (isObject(entry.sender) && entry.sender.role === 'coordinator' && isString(entry.sender.agentId)))
      && (entry.handoffId === undefined ? entry.sourceFeature === undefined : isString(entry.handoffId) && isString(entry.sourceFeature))
      && (entry.wakeRevision === undefined || (entry.kind !== 'information' && isRevision(entry.wakeRevision)
        && entry.wakeRevision >= entry.revision && entry.wakeRevision <= record.revision)))
    || !Array.isArray(record.events) || !record.events.every(entry => isEntry(entry, record) && isString(entry.text)
      && (entry.kind === 'wake' || entry.kind === 'failure') && isString(entry.sourceId) && isReceiptList(entry.receiptIds))
    || !Array.isArray(record.toolResults) || !record.toolResults.every(entry => isEntry(entry, record)
      && isString(entry.tool) && isString(entry.summary))) {
    throw new Error('Invalid delegation record');
  }
  const handoffs = record.handoffs === undefined ? [] : record.handoffs;
  if (!Array.isArray(handoffs) || !handoffs.every(handoff => isHandoff(handoff, record.revision))
    || new Set(handoffs.map(handoff => handoff.handoffId)).size !== handoffs.length) {
    throw new Error('Invalid delegation handoff records');
  }
  const targetByHandoff = new Map(handoffs.map(handoff => [handoff.handoffId, handoff.target.feature]));
  if (record.reports.some(report => report.handoffId !== undefined && targetByHandoff.get(report.handoffId) !== report.sourceFeature)) {
    throw new Error('Invalid delegation handoff report reference');
  }
  return { ...record, handoffs };
}

export function createDelegationStore(dataDir: string) {
  const directory = path.resolve(dataDir, 'runtime', 'delegations');
  const participantDirectory = path.resolve(dataDir, 'runtime', 'delegation-participants');
  const pending = new Set<Promise<unknown>>();

  function filePath(id: string, storage = directory) {
    if (!delegationIdPattern.test(id)) throw missingDelegation();
    return path.join(storage, `${id}.json`);
  }

  function participantRecord(record: StoredDelegation) {
    return !isSessionDelegationOwner(record.owner) || record.initiator !== undefined;
  }

  function readRaw(id: string, storage: string): Promise<string | undefined> {
    return fs.readFile(filePath(id, storage), 'utf-8').catch(error => {
      if (error.code === 'ENOENT') return undefined;
      throw delegationError('DELEGATION_READ_FAILED', 'io', `无法读取委托 ${id}`, error);
    });
  }

  async function read(id: string): Promise<StoredDelegation | undefined> {
    const [legacy, participant] = await Promise.all([readRaw(id, directory), readRaw(id, participantDirectory)]);
    const raw = legacy ?? participant;
    if (raw === undefined) return undefined;
    try {
      if (legacy !== undefined && participant !== undefined) throw new Error('Duplicate stored delegation');
      const record = parseRecord(raw, id);
      if (participantRecord(record) !== (participant !== undefined)) throw new Error('Unexpected delegation storage directory');
      return record;
    } catch (error) {
      throw delegationError('DELEGATION_CORRUPT', 'io', `委托 ${id} 的持久化记录损坏`, error);
    }
  }

  async function write(record: StoredDelegation) {
    try {
      const storage = participantRecord(record) ? participantDirectory : directory;
      await atomicWriteFile(filePath(record.id, storage), JSON.stringify(record));
    } catch (error) {
      throw delegationError('DELEGATION_WRITE_FAILED', 'io', `无法写入委托 ${record.id}`, error);
    }
  }

  async function ids() {
    const files = (await Promise.all([fs.readdir(directory), fs.readdir(participantDirectory)])).flat();
    const ids = files.filter(file => file.endsWith('.json')).map(file => file.slice(0, -5));
    return [...new Set(ids.filter(id => delegationIdPattern.test(id)))];
  }

  async function serialize<T>(id: string, operation: () => Promise<T>): Promise<T> {
    // Both layouts share the lock for a given ID.
    const key = filePath(id);
    const previous = queues.get(key) ?? Promise.resolve();
    const result = previous.catch(() => {}).then(operation);
    queues.set(key, result);
    pending.add(result);
    try {
      return await result;
    } finally {
      pending.delete(result);
      if (queues.get(key) === result) queues.delete(key);
    }
  }

  async function drain() {
    while (pending.size > 0) await Promise.allSettled(pending);
  }

  async function initialize() {
    await Promise.all([fs.mkdir(directory, { recursive: true }), fs.mkdir(participantDirectory, { recursive: true })]);
  }

  return { initialize, ids, read, write, serialize, drain };
}
