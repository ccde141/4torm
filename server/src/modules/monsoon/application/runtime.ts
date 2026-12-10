import { FrameworkError, frameworkError } from '../../../engine/shared/framework-error.js';
import {
  MonsoonSessionRegistry, type MonsoonRuntimeSnapshot, type SessionLeaseFactory,
} from '../runtime/session-registry.js';
import { MonsoonRunnerAdapter } from '../runtime/runner-adapter.js';
import type { MonsoonTurn, MonsoonTurnOutcome, MonsoonTurnSpec } from '../runtime/turn-contract.js';
import { createHash } from 'node:crypto';
import type { ProbeItem, ProbeStatus } from '../../../shared/probes/public.js';
import type { MonsoonRunRecord } from '../domain/run-record.js';
import type { MonsoonRunRepository } from '../infrastructure/run-repository.js';
import { OperationNotifier } from '../../../engine/collaboration/operation-notifier.js';
import type { RunRecoveryIssue } from '../../../engine/shared/run-recovery.js';

export class MonsoonRuntime {
  private readonly sessions: MonsoonSessionRegistry;
  private readonly records = new Map<string, MonsoonRunRecord>();
  private readonly notifier = new OperationNotifier();
  private readonly preparing = new Set<Promise<unknown>>();
  private readonly executing = new Set<Promise<void>>();
  private stopping = false;
  private shutdownTask?: Promise<void>;
  private recoveryFailure?: Error;
  private recoveredIssues: readonly RunRecoveryIssue[] = [];

  constructor(
    private readonly repository: MonsoonRunRepository,
    acquireLease: SessionLeaseFactory,
    private readonly clock: () => string = () => new Date().toISOString(),
    private readonly adapter = new MonsoonRunnerAdapter(),
  ) { this.sessions = new MonsoonSessionRegistry(acquireLease); }

  async initialize(): Promise<number> {
    try {
      const recovered = await this.repository.recover(this.clock());
      this.records.clear();
      for (const record of recovered.records) this.records.set(record.sessionId, record);
      this.recoveredIssues = recovered.issues ?? [];
      this.recoveryFailure = undefined;
      return recovered.crashed;
    } catch (error) {
      this.recoveryFailure = error instanceof Error ? error : new Error('季风启动恢复失败', { cause: error });
      throw this.recoveryFailure;
    }
  }

  recoveryIssues(): readonly RunRecoveryIssue[] { return this.recoveredIssues; }

  async prepare(sessionId: string, spec: MonsoonTurnSpec, runId: string): Promise<MonsoonTurn> {
    this.assertAccepting();
    const pending = this.prepareRunner(sessionId, spec, runId);
    this.preparing.add(pending);
    try { return await pending; }
    finally { this.preparing.delete(pending); }
  }

  private async prepareRunner(sessionId: string, spec: MonsoonTurnSpec, runId: string): Promise<MonsoonTurn> {
    const runner = this.sessions.reserve(sessionId, spec.agentId, runId, () => this.adapter.create(spec));
    if (!runner) throw frameworkError({ code: 'MONSOON_SESSION_BUSY', kind: 'conflict',
      message: '会话正在执行中', source: 'monsoon.runtime', retryable: false });
    try {
      await this.adapter.ready(runner);
      this.assertPrepared(sessionId, runner, runId);
      return runner;
    } catch (error) {
      if (error instanceof FrameworkError && error.data.code === 'MONSOON_RUN_CANCELLED') {
        await this.fail(sessionId, runner, runId, error.data);
      } else {
        this.sessions.releasePreparation(sessionId, runner, runId);
      }
      throw error;
    }
  }

  get(sessionId: string): MonsoonTurn | undefined {
    return this.sessions.get(sessionId) as MonsoonTurn | undefined;
  }

  getWaitingRunId(sessionId: string, runner: MonsoonTurn): string | undefined {
    const claim = this.sessions.claim(sessionId);
    return claim?.runner === runner && claim.phase === 'human-input' ? claim.runId : undefined;
  }

  claimResume(sessionId: string, runner: MonsoonTurn, runId: string): boolean {
    if (this.stopping) return false;
    return this.sessions.claimResume(sessionId, runner, runId);
  }

  assertPrepared(sessionId: string, runner: MonsoonTurn, runId: string): void {
    this.assertAccepting();
    if (this.isPrepared(sessionId, runner, runId)) return;
    throw frameworkError({ code: 'MONSOON_RUN_CANCELLED', kind: 'conflict',
      message: '本轮已停止或不再拥有会话', source: 'monsoon.runtime', retryable: false });
  }

  isPrepared(sessionId: string, runner: MonsoonTurn, runId: string): boolean {
    const claim = this.sessions.claim(sessionId);
    return !this.stopping && claim?.runner === runner && claim.runId === runId
      && claim.phase === 'preparing' && !claim.cancelled && !claim.settling;
  }

  releasePreparation(sessionId: string, runner: MonsoonTurn, runId: string): void {
    this.sessions.releasePreparation(sessionId, runner, runId);
  }

  async markRunning(sessionId: string, runner: MonsoonTurn, runId: string): Promise<void> {
    this.assertPrepared(sessionId, runner, runId);
    await this.store(recordFor(sessionId, runId, runner.getAgentId(), 'running', 'streaming', this.clock()));
  }

  startExecution(sessionId: string, runner: MonsoonTurn, runId: string): boolean {
    if (this.stopping || !this.sessions.markRunning(sessionId, runner, runId)) return false;
    queueMicrotask(() => {
      if (this.sessions.owns(sessionId, runner, runId)) this.notifier.publish({ operationId: sessionId, runId });
    });
    return true;
  }

  cancelTransport(sessionId: string, runner: MonsoonTurn, runId: string): void {
    // A stream from an earlier question can close after the same runner has been resumed.
    if (this.sessions.claim(sessionId)?.phase !== 'human-input') this.sessions.cancel(sessionId, runner, runId);
  }

  markDelegationWaiting(sessionId: string, runner: MonsoonTurn, runId: string, waiting: boolean): void {
    if (!this.sessions.markModelWaiting(sessionId, runner, runId, waiting)) return;
    this.notifier.publish({ operationId: sessionId, runId });
  }

  async complete(
    sessionId: string, runner: MonsoonTurn, runId: string,
    status: MonsoonTurnOutcome,
    recordTerminal?: (status: MonsoonTurnOutcome) => Promise<void>,
  ): Promise<MonsoonTurnOutcome | undefined> {
    const claim = this.sessions.beginSettlement(sessionId, runner, runId);
    if (!claim) return;
    const finalStatus = claim.cancelled && status === 'waiting' ? 'aborted' : status;
    try {
      await recordTerminal?.(finalStatus);
      await this.store(recordFor(sessionId, runId, runner.getAgentId(), finalStatus, finalStatus, this.clock()));
    } catch (error) {
      this.sessions.restoreSettlement(sessionId, claim);
      throw error;
    }
    if (finalStatus === 'waiting') this.sessions.markWaiting(sessionId, runner, runId);
    else this.sessions.clear(sessionId, runner, runId);
    this.notifier.publish({ operationId: sessionId, runId });
    return finalStatus;
  }

  async fail(
    sessionId: string, runner: MonsoonTurn, runId: string,
    failure?: { code?: string; message?: string },
  ): Promise<void> {
    const claim = this.sessions.beginSettlement(sessionId, runner, runId);
    if (!claim) return;
    const status = claim.cancelled && failure?.code === 'MONSOON_RUN_CANCELLED' ? 'aborted' : 'failed';
    try {
      await this.store({
        ...recordFor(sessionId, runId, runner.getAgentId(), status, status, this.clock()),
        ...(status === 'failed' && failure?.code ? { errorCode: failure.code } : {}),
        ...(status === 'failed' && failure?.message ? { errorMessage: failure.message } : {}),
      });
    } finally {
      this.sessions.clear(sessionId, runner, runId);
      this.notifier.publish({ operationId: sessionId, runId });
    }
  }

  async abort(sessionId: string, expectedRunId?: string): Promise<boolean> {
    const claim = this.sessions.claim(sessionId);
    if (expectedRunId && claim?.runId !== expectedRunId && claim?.previousWaitingRunId !== expectedRunId) {
      throw frameworkError({
        code: 'MONSOON_RUN_MISMATCH', kind: 'conflict',
        message: '目标执行已经被更新', source: 'monsoon.runtime', retryable: false,
      });
    }
    const teamStopped = this.adapter.stopTeam(sessionId);
    const runner = this.get(sessionId);
    if (!claim || !runner) return teamStopped;
    const { runId, phase } = claim;
    if (!this.sessions.cancel(sessionId, runner, runId)) return teamStopped;
    if (phase === 'human-input' && this.sessions.beginSettlement(sessionId, runner, runId, true)) {
      try { await this.store(recordFor(sessionId, runId, runner.getAgentId(), 'aborted', 'aborted', this.clock())); }
      finally {
        this.sessions.clear(sessionId, runner, runId);
        this.notifier.publish({ operationId: sessionId, runId });
      }
    }
    return true;
  }

  snapshot(): MonsoonRuntimeSnapshot {
    if (this.recoveryFailure) throw this.recoveryFailure;
    const active = this.sessions.snapshot().items;
    const items = new Map<string, ProbeItem>([...this.records.values()].map(record => [record.sessionId, {
      operationId: record.sessionId, runId: record.runId, agentId: record.agentId,
      title: record.sessionId, status: record.status, phase: record.phase,
      updatedAt: record.updatedAt, errorCode: record.errorCode, errorMessage: record.errorMessage,
    }] as const));
    for (const item of active) {
      items.set(item.operationId, item);
    }
    const ordered = [...items.values()].sort((left, right) => left.operationId.localeCompare(right.operationId));
    const revision = createHash('sha256').update(JSON.stringify(ordered)).digest('hex').slice(0, 16);
    return { revision, items: ordered };
  }

  findRun(sessionId: string, runId: string): ProbeItem | undefined {
    const previousQuestion = this.sessions.claim(sessionId)?.previousWaitingRunId === runId;
    const item = this.snapshot().items.find(candidate =>
      candidate.operationId === sessionId && (candidate.runId === runId || previousQuestion));
    return item ? structuredClone(previousQuestion ? { ...item, runId, status: 'waiting', phase: 'human-input' } : item) : undefined;
  }

  subscribeRun(sessionId: string, runId: string, listener: () => void): () => void {
    return this.notifier.subscribe({ operationId: sessionId, runId }, listener);
  }

  isStopping(): boolean { return this.stopping; }

  /** Covers context compilation and journal admission as well as runner readiness. */
  async trackPreparation<T>(work: () => Promise<T>): Promise<T> {
    this.assertAccepting();
    const pending = Promise.resolve().then(() => { this.assertAccepting(); return work(); });
    this.preparing.add(pending);
    try { return await pending; }
    finally { this.preparing.delete(pending); }
  }

  /** The completion includes event journals and terminal persistence, not just model output. */
  async trackExecution(work: () => Promise<void>): Promise<void> {
    this.assertAccepting();
    const pending = Promise.resolve().then(work);
    this.executing.add(pending);
    // Observe rejection on the cleanup branch without replacing the caller's rejected promise.
    void pending.then(() => this.executing.delete(pending), () => this.executing.delete(pending));
    return pending;
  }

  shutdown(): Promise<void> {
    if (!this.shutdownTask) {
      this.stopping = true;
      this.shutdownTask = Promise.resolve().then(() => this.drainShutdown());
    }
    return this.shutdownTask;
  }

  private async drainShutdown(): Promise<void> {
    const errors: unknown[] = [];
    const preparations = Promise.allSettled([...this.preparing]);
    const executions = Promise.allSettled([...this.executing]);
    try { this.sessions.stopAll(); } catch (error) { errors.push(error); }
    try { await this.adapter.shutdown(); } catch (error) { errors.push(error); }
    for (const result of [...await preparations, ...await executions]) {
      if (result.status === 'rejected' && !(result.reason instanceof FrameworkError
        && ['MONSOON_RUNTIME_CLOSING', 'MONSOON_RUN_CANCELLED'].includes(result.reason.data.code))) errors.push(result.reason);
    }
    this.sessions.releaseAll();
    if (errors.length) throw new AggregateError(errors, '季风模块关闭失败');
  }

  private assertAccepting(): void {
    if (this.recoveryFailure) throw this.recoveryFailure;
    if (this.stopping) throw frameworkError({
      code: 'MONSOON_RUNTIME_CLOSING', kind: 'conflict', message: '季风模块正在关闭',
      source: 'monsoon.runtime', retryable: false,
    });
  }

  private async store(record: MonsoonRunRecord): Promise<void> {
    await this.repository.save(record);
    this.records.set(record.sessionId, record);
  }
}

function recordFor(
  sessionId: string, runId: string, agentId: string,
  status: ProbeStatus, phase: string, updatedAt: string,
): MonsoonRunRecord {
  return { schemaVersion: 1, sessionId, runId, agentId, status, phase, updatedAt };
}
