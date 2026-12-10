import { AgentCollaborationGateway } from '../engine/collaboration/agent-gateway.js';
import { CollaborationArtifactReceipts, isArtifactReceiptId } from '../engine/collaboration/artifact-receipts.js';
import { createAgentDelegationPort } from '../engine/collaboration/delegation-tools.js';
import { CollaborationReceiptStore } from '../engine/collaboration/receipts.js';
import type { CollaborationRouter } from '../engine/collaboration/router.js';
import { createDelegationEngine, isDelegationOwner, type DelegationEngine, type DelegationOwner, type DelegationRecord, type DelegationReport,
  type FeatureDelegationOwner } from '../engine/delegation/public.js';
import { loadAgent } from '../engine/shared/agent-loader.js';
import { frameworkError, frameworkErrorFromUnknown } from '../engine/shared/framework-error.js';
import type { MonsoonDelegationPort } from '../modules/monsoon/public.js';
import { createDelegationActivitySource, snapshotDelegationHistory } from './delegation-activity.js';
import { DelegationHandoffs, type DelegationHandoffTargetAdapter } from './delegation-handoffs.js';
import { DelegationOperations } from './delegation-operations.js';
import { delegatedScope, runFeatureCoordinator, type CoordinatorExecutionPort } from './feature-coordinator-runner.js';
import { FeatureCoordinatorSettings, type FeatureCoordinatorTarget } from './feature-coordinator-settings.js';

export interface FeatureDelegationSource {
  feature: string;
  /** Verify the actual caller and its scope at each use. Null means the scope is unavailable or unauthorized. */
  actions(owner: FeatureDelegationOwner): Promise<ReadonlySet<string> | null>;
}

export interface CoordinatorObservationPort {
  begin(record: DelegationRecord): Promise<{ emit: NonNullable<CoordinatorExecutionPort['onEvent']>; finish(): Promise<void> }>;
  changed(record: DelegationRecord): void;
}

/** Resolve the effective model from the verified initiating scope, outside model-supplied tool arguments. */
export interface DelegationCallerModelPort {
  resolve(owner: DelegationOwner): Promise<string | undefined>;
}

export function createFeatureDelegationRuntime(dataDir: string, router: CollaborationRouter,
  targets: readonly FeatureCoordinatorTarget[], receivers: readonly DelegationHandoffTargetAdapter[] = [],
  sources: readonly FeatureDelegationSource[] = [], observations: ReadonlyMap<string, CoordinatorObservationPort> = new Map(),
  callerModels?: DelegationCallerModelPort) {
  const sourceByFeature = new Map<string, FeatureDelegationSource>();
  for (const source of sources) {
    if (sourceByFeature.has(source.feature) || !router.registeredFeatures().includes(source.feature)
      || typeof source.actions !== 'function') {
      throw participantError('DELEGATION_SOURCE_INVALID', 'validation', '委托发起功能区未注册或重复登记');
    }
    sourceByFeature.set(source.feature, source);
  }
  const sourceActions = async (owner: FeatureDelegationOwner) => isDelegationOwner(owner)
    ? await sourceByFeature.get(owner.feature)?.actions(owner) ?? null : null;
  async function requireParticipant(owner: FeatureDelegationOwner) {
    if (!await sourceActions(owner)) throw participantError(
      'DELEGATION_PARTICIPANT_FORBIDDEN', 'permission', '当前身份无权使用此委托范围');
  }

  const settings = new FeatureCoordinatorSettings(dataDir, targets);
  const receipts = new CollaborationReceiptStore(dataDir, router);
  const engine: DelegationEngine = createDelegationEngine({ dataDir,
    resolveCallerModel: callerModels && (owner => callerModels.resolve(owner)),
    expandActionGrants: (record, requested) =>
      gateway.delegationActionAdditions(record.feature, record.owner, delegatedScope(record), requested),
    async run(turn) {
    const { id, owner, revision } = turn.record;
    const observation = await observations.get(turn.record.feature)?.begin(turn.record).catch(error => {
      console.warn('[coordinator observation] Cannot open trace', error);
      return undefined;
    });
    try { await runFeatureCoordinator(dataDir, settings, gateway, turn, {
      onEvent: observation?.emit,
      receipts: () => receipts.list(id),
      track: async (feature, operation, agentId) => {
        await operations.track(id, feature, operation, { type: 'agent', id: agentId, actingAs: 'human' });
      },
      hasPendingOperations: () => operations.hasPending(id, turn.record.feature),
      hasContinuation: async () => {
        if (operations.hasPending(id, turn.record.feature)) return true;
        return (await engine.inspect(owner, id)).events.some(event => event.kind === 'wake' && event.revision > revision);
      },
    }); } finally {
      await observation?.finish().catch(error => console.warn('[coordinator observation] Cannot save trace', error));
    }
  }, onChange(notice) {
    observations.get(notice.record.feature)?.changed(notice.record);
    if (notice.record.status === 'completed') operations.forget(notice.record.id);
  } });
  const operations = new DelegationOperations(router, engine, receipts);
  const artifacts = new CollaborationArtifactReceipts(dataDir, router);
  const handoffs = new DelegationHandoffs(engine, router, () => gateway, artifacts, operations, receivers);
  const agentPort = createAgentDelegationPort({
    features: settings.features(), service: engine,
    availability: async feature => {
      const availability = (await settings.status(feature)).availability;
      return availability === 'offline' && callerModels ? 'unknown' : availability;
    },
    coordinatorActions: feature => settings.actions(feature),
    coordinatorResource: (feature, tool) => settings.resourceForAction(feature, tool),
    coordinatorOrganization: feature => settings.organization(feature),
    monsoonQueries: feature => settings.monsoonQueries(feature),
    monsoonQueryGuard: (feature, tool, input) => settings.monsoonQueryGuard(feature, tool, input),
    readReceipt: (_owner, delegationId, receiptId) => isArtifactReceiptId(receiptId)
      ? handoffs.readArtifactReceipt(delegationId, receiptId) : receipts.read(delegationId, receiptId),
    ...(receivers.length ? {
      prepareArtifact: (owner, delegationId, revision) => handoffs.prepareArtifact(owner, delegationId, revision),
      handoff: (owner, input, signal) => handoffs.start(owner, input, signal),
    } : {}),
  });
  const monsoonObservationOnly = new Set(targets.filter(target => target.monsoonObservationOnly).map(target => target.feature));
  const gateway: AgentCollaborationGateway = new AgentCollaborationGateway(
    router, agentId => loadAgent(dataDir, agentId), agentPort, monsoonObservationOnly, sourceActions,
  );

  const participants = {
    invoke: (owner: FeatureDelegationOwner, tool: string, input: unknown, options?: {
      signal?: AbortSignal; recipient?: FeatureDelegationOwner;
    }) => gateway.invokeDelegation(tool, input, owner, options?.signal, options?.recipient),
    async list(owner: FeatureDelegationOwner) {
      await requireParticipant(owner);
      return engine.list(owner);
    },
    async subscribe(owner: FeatureDelegationOwner, changed: (update: {
      delegationId: string; wake: boolean;
    }) => void) {
      await requireParticipant(owner);
      return engine.subscribe(owner, notice => changed({ delegationId: notice.record.id, wake: notice.wake }));
    },
    async acknowledge(owner: FeatureDelegationOwner, id: string, revision: number) {
      await requireParticipant(owner);
      return engine.acknowledge(owner, id, revision);
    },
  };

  const monsoon: MonsoonDelegationPort = {
    async snapshot(owner) {
      const records = await engine.list(owner);
      return {
        outstanding: records.some(record => !['completed', 'paused', 'failed'].includes(record.status)),
        reports: records.filter(record => record.status !== 'paused').flatMap(record => record.reports.flatMap(report =>
          (report.wakeRevision ?? 0) > record.acknowledgedRevision ? [toMonsoonReport(record, report)] : []))
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.revision - b.revision),
      };
    },
    subscribe(owner, listener) {
      return engine.subscribe(owner, ({ record, report, wake }) => listener({ wake,
        ...(report?.kind === 'information' ? { progress: toMonsoonReport(record, report) } : {}),
      }));
    },
    acknowledge: (owner, id, revision) => engine.acknowledge(owner, id, revision),
  };

  const activityTitles = new Map<string, string>();
  for (const { feature, definition } of router.listAgentTools()) {
    if (definition.frameworkCapability) activityTitles.set(feature, definition.frameworkCapability.title);
  }
  for (const target of targets) if (target.title) activityTitles.set(target.feature, target.title);
  const activity = createDelegationActivitySource(engine, activityTitles);

  return { settings, gateway, engine, participants, monsoon, activity,
    async branchHistory(owner: { agentId: string; sessionId: string }) {
      return (await engine.list(owner)).map(record => snapshotDelegationHistory(record, activityTitles));
    },
    async restoreOperations() {
      for (const record of await engine.listOpen()) {
        try {
          await handoffs.restore(record);
          await operations.restore(record.id, receipt => record.handoffs.some(handoff => handoff.target.feature === receipt.feature
            && handoff.operation?.operationId === receipt.operationId && handoff.operation.runId === receipt.runId));
          const latest = await engine.inspect(record.owner, record.id);
          if (latest.status === 'waiting' && !operations.hasPending(record.id, record.feature)) await engine.fail(record.id, {
            sourceId: `startup:${latest.generation}`, generation: latest.generation,
            text: '重启后未找到可继续监控的运行。已保留原委托和回执，请核对后沿原句柄继续。',
          });
        } catch (error) {
          const failure = frameworkErrorFromUnknown(error, 'delegation.restore');
          await engine.fail(record.id, { sourceId: `startup:${record.generation}`, generation: record.generation,
            text: `重启后无法恢复下游运行监控（${failure.code}），原记录已保留。` });
        }
      }
    },
    async dispose() {
      await handoffs.dispose();
      await Promise.all([engine.dispose(), operations.dispose()]);
    },
  };
}

function participantError(code: string, kind: 'validation' | 'permission', message: string) {
  return frameworkError({ code, kind, message, source: 'delegation.participants', retryable: false });
}

function toMonsoonReport(record: DelegationRecord, report: DelegationReport) {
  return { id: report.id, feature: report.sourceFeature ?? record.feature, delegationId: record.id,
    revision: report.wakeRevision ?? report.revision, kind: report.kind, text: report.text,
    receiptIds: report.receiptIds, createdAt: report.createdAt, sender: report.sender,
    ...(report.handoffId ? { handoffId: report.handoffId } : {}) };
}
