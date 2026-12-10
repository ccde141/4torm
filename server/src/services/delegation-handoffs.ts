import { participantActor, type AgentCollaborationGateway } from '../engine/collaboration/agent-gateway.js';
import { AgentToolOutput, type CollaborationContext, type FeatureArtifactSnapshot, type OperationIdentity } from '../engine/collaboration/contracts.js';
import { CollaborationArtifactReceipts, type CollaborationArtifactReceipt } from '../engine/collaboration/artifact-receipts.js';
import type { CollaborationRouter } from '../engine/collaboration/router.js';
import { isSessionDelegationOwner, type DelegationEngine, type DelegationHandoff, type DelegationOwner,
  type DelegationRecord } from '../engine/delegation/public.js';
import { frameworkError, frameworkErrorFromUnknown, type FrameworkErrorKind } from '../engine/shared/framework-error.js';
import type { DelegationOperations } from './delegation-operations.js';
import { delegatedScope } from './feature-coordinator-runner.js';

export interface DelegationHandoffTargetAdapter {
  feature: string;
  action: string;
  input(resourceId: string, artifact: FeatureArtifactSnapshot, receiptId: string): Record<string, unknown>;
  rejectedStart?(error: unknown): { code: string; message: string } | undefined;
}

interface HandoffRequest {
  delegationId: string;
  handoffId: string;
  receiptId: string;
  targetFeature: string;
  targetResourceId: string;
}

export class DelegationHandoffs {
  private readonly targets = new Map<string, DelegationHandoffTargetAdapter>();
  private readonly pending = new Set<Promise<DelegationHandoff>>();
  private stopping = false;

  constructor(private readonly engine: DelegationEngine, private readonly router: CollaborationRouter,
    private readonly gateway: () => AgentCollaborationGateway, private readonly artifacts: CollaborationArtifactReceipts,
    private readonly operations: DelegationOperations, receivers: readonly DelegationHandoffTargetAdapter[]) {
    for (const receiver of receivers) {
      const binding = router.resolveAgentTool(receiver.action);
      const access = router.agentAccess(binding.feature, binding.method);
      if (this.targets.has(receiver.feature) || binding.feature !== receiver.feature || access.kind !== 'command'
        || access.outputMode !== 'operation' || access.permission !== 'execute') {
        throw handoffError('HANDOFF_RECEIVER_INVALID', 'validation', '接收区必须注册可核验的执行入口');
      }
      this.targets.set(receiver.feature, receiver);
    }
  }

  async prepareArtifact(owner: DelegationOwner, delegationId: string, revision: string) {
    const record = await this.engine.inspect(owner, delegationId);
    const resourceId = await this.requireSourceGrant(record);
    return this.artifactMetadata(await this.artifacts.issue(record.id, record.feature, resourceId, revision, sourceContext(record)));
  }

  async readArtifactReceipt(delegationId: string, receiptId: string) {
    return this.artifactMetadata(await this.artifacts.read(delegationId, receiptId));
  }

  private artifactMetadata(receipt: CollaborationArtifactReceipt) {
    const { artifact, ...metadata } = receipt;
    return { ...metadata, artifact: { artifactId: artifact.artifactId, revision: artifact.revision,
      schemaVersion: artifact.schemaVersion, type: artifact.type } };
  }

  start(owner: DelegationOwner, input: HandoffRequest, signal?: AbortSignal): Promise<DelegationHandoff> {
    if (this.stopping) throw handoffError('HANDOFF_CLOSING', 'cancelled', '委托交接正在关闭');
    const task = this.startOnce(owner, input, signal);
    this.pending.add(task);
    void task.then(() => this.pending.delete(task), () => this.pending.delete(task));
    return task;
  }

  async restore(record: DelegationRecord) {
    for (const handoff of record.handoffs) {
      if (!handoff.operation || (handoff.status !== 'running' && handoff.status !== 'unconfirmed')) continue;
      try { await this.watch(record, handoff); }
      catch (error) { await this.markUnconfirmed(record.owner, record.id, handoff.handoffId, error); }
    }
  }

  async dispose() { this.stopping = true; await Promise.allSettled(this.pending); }

  private async startOnce(owner: DelegationOwner, input: HandoffRequest, signal?: AbortSignal) {
    const record = await this.engine.inspect(owner, input.delegationId);
    const retry = record.handoffs.find(handoff => handoff.handoffId === input.handoffId);
    if (retry) {
      if (retry.source.receiptId !== input.receiptId || retry.target.feature !== input.targetFeature
        || retry.target.resourceId !== input.targetResourceId) throw handoffError(
        'HANDOFF_RETRY_MISMATCH', 'conflict', '交接标识已绑定其他来源或目标');
      if (!retry.startRejectionCode) return retry;
    }
    if (record.status !== 'delivery') throw handoffError('HANDOFF_SOURCE_NOT_READY', 'conflict', '来源委托须已交付');
    const target = this.targets.get(input.targetFeature);
    if (!target || target.feature === record.feature) throw handoffError('HANDOFF_TARGET_UNAVAILABLE', 'not_found', '未注册该跨区接收入口');
    if (!await this.gateway().canDispatchFor(owner, target.feature, target.action, input.targetResourceId)) throw handoffError(
      'HANDOFF_TARGET_FORBIDDEN', 'permission', '当前交接方没有目标区的执行授权');
    await this.requireSourceGrant(record);
    const source = await this.artifacts.read(record.id, input.receiptId);
    this.requireMatchingArtifact(record, source);
    const artifact = await this.artifacts.redeem(source, { ...sourceContext(record), signal });
    const command = target.input(input.targetResourceId, artifact, source.id);
    signal?.throwIfAborted();
    const claim = await this.engine.claimHandoff(owner, record.id, { handoffId: input.handoffId,
      source: { feature: source.feature, receiptId: source.id, artifactId: artifact.artifactId, revision: artifact.revision },
      target: { feature: target.feature, resourceId: input.targetResourceId } }, retry?.revision);
    if (!claim.claimed) return claim.handoff;
    return this.launch(record, claim.handoff, target, command);
  }

  private async launch(record: DelegationRecord, handoff: DelegationHandoff, target: DelegationHandoffTargetAdapter,
    command: Record<string, unknown>) {
    const { id, owner } = record;
    const { handoffId } = handoff;
    try {
      await this.requireSourceGrant(record);
      if (!await this.gateway().canDispatchFor(owner, target.feature, target.action, handoff.target.resourceId)) {
        throw handoffError('HANDOFF_TARGET_FORBIDDEN', 'permission', '当前交接方没有目标区的执行授权');
      }
    }
    catch (error) {
      const code = frameworkErrorFromUnknown(error, 'delegation.handoff').code;
      return this.engine.finishHandoff(owner, id, handoffId, { status: 'failed', startRejectionCode: code,
        message: `交接启动前的授权核验失败（${code}）。` });
    }
    let result: unknown;
    try {
      // A reserved start belongs to the original owner even if the tool transport disconnects.
      result = await this.gateway().dispatchFor(owner, target.feature, target.action, command, handoff.target.resourceId);
    } catch (error) {
      const rejection = target.rejectedStart?.(error);
      if (!rejection) return this.markUnconfirmed(owner, id, handoffId, error);
      return this.engine.finishHandoff(owner, id, handoffId, { status: 'failed', startRejectionCode: rejection.code,
        message: rejection.message });
    }
    try {
      const operation = readOperation(result, handoff.target.resourceId);
      const running = await this.engine.recordHandoffOperation(owner, id, handoffId, operation);
      await this.watch(record, running);
      return (await this.engine.inspect(owner, id)).handoffs.find(item => item.handoffId === handoffId)!;
    } catch (error) { return this.markUnconfirmed(owner, id, handoffId, error); }
  }

  private async watch(record: DelegationRecord, handoff: DelegationHandoff) {
    if (!handoff.operation) throw handoffError('HANDOFF_TARGET_OPERATION_MISSING', 'conflict', '交接缺少接收方运行句柄');
    const initial = await this.operations.track(record.id, handoff.target.feature, handoff.operation, participantActor(record.owner), async (receipt, code) => {
      if (code) {
        await this.markUnconfirmed(record.owner, record.id, handoff.handoffId, { code, kind: 'io',
          message: '无法读取目标运行事实', source: 'delegation.handoff', retryable: false });
        return;
      }
      const status = receipt.fact.status;
      if (status === 'running' || status === 'queued') return;
      if (status === 'waiting') {
        const detail = receipt.fact.waitingReason ?? '需要人工处理';
        await this.engine.reportHandoffWaiting(record.owner, record.id, handoff.handoffId, receipt.id,
          `目标区 ${handoff.target.feature} 的运行 ${receipt.runId} 等待接续（${detail}），请核验接收方回执。`);
        return;
      }
      await this.engine.finishHandoff(record.owner, record.id, handoff.handoffId, {
        status: status === 'completed' ? 'completed' : 'failed', receiptId: receipt.id,
        message: `目标区 ${handoff.target.feature} 的运行 ${receipt.runId} 已结算，状态 ${status}，请核验接收方回执。`,
      });
    });
    if (handoff.status === 'unconfirmed' && ['running', 'queued', 'waiting'].includes(initial.fact.status)) {
      await this.engine.recordHandoffOperation(record.owner, record.id, handoff.handoffId, handoff.operation);
    }
  }

  private markUnconfirmed(owner: DelegationOwner, id: string, handoffId: string, error: unknown) {
    const failure = frameworkErrorFromUnknown(error, 'delegation.handoff');
    return this.engine.finishHandoff(owner, id, handoffId, { status: 'unconfirmed',
      message: `目标区交接结果待核验（${failure.code}），请沿原交接标识检查。` });
  }

  private async requireSourceGrant(record: DelegationRecord) {
    const action = this.router.artifactReadAction(record.feature);
    const scope = delegatedScope(record);
    if (!scope.resourceId || !action || !record.actions?.includes(action)
      || !(await this.gateway().delegationActionsFor(record.feature, record.initiator ?? record.owner, scope)).has(action)) {
      throw handoffError('HANDOFF_SOURCE_FORBIDDEN', 'permission', '委托没有此来源资源的当前读取授权');
    }
    return scope.resourceId;
  }

  private requireMatchingArtifact(record: DelegationRecord, receipt: CollaborationArtifactReceipt) {
    if (receipt.feature !== record.feature || receipt.artifact.artifactId !== delegatedScope(record).resourceId) throw handoffError(
      'HANDOFF_SOURCE_MISMATCH', 'conflict', '产物回执与本委托的来源范围不一致');
  }
}

function sourceContext(record: DelegationRecord): CollaborationContext {
  const source = record.initiator ?? record.owner;
  return { actor: participantActor(source), audience: 'agent', enabledFeatures: new Set([record.feature]),
    permissions: new Set(['observe']), requestId: isSessionDelegationOwner(source) ? source.sessionId : source.scopeId };
}

function readOperation(result: unknown, expected: string): OperationIdentity {
  const output = result instanceof AgentToolOutput ? result.value : result;
  if (!output || typeof output !== 'object' || !('operationId' in output) || output.operationId !== expected
    || !('runId' in output) || typeof output.runId !== 'string') throw handoffError(
    'HANDOFF_TARGET_OPERATION_MISMATCH', 'conflict', '接收方返回了不属于指定目标的运行句柄');
  return { operationId: output.operationId, runId: output.runId };
}

function handoffError(code: string, kind: FrameworkErrorKind, message: string) {
  return frameworkError({ code, kind, message, source: 'delegation.handoff', retryable: false });
}
