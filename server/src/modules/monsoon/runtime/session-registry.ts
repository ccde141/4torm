import { createHash } from 'node:crypto';
import type { MonsoonTurn } from './turn-contract.js';
import type { ObservationItem } from '../../../engine/collaboration/contracts.js';

export type MonsoonRunnerHandle = Pick<MonsoonTurn,
  'isBusy' | 'isSuspended' | 'getAgentId' | 'getInputRuntime' | 'abort'>;
export type SessionLeaseFactory = (agentId: string, sessionId: string) => (() => void) | null;

interface RegistryEntry {
  runner: MonsoonRunnerHandle;
  runId: string;
  previousWaitingRunId?: string;
  phase: 'preparing' | 'streaming' | 'human-input' | 'delegation-waiting';
  cancelled: boolean;
  settling: boolean;
  release: () => void;
  updatedAt: string;
}

type TurnClaim = Readonly<Omit<RegistryEntry, 'release'>>;

export interface MonsoonRuntimeSnapshot {
  revision: string;
  items: ObservationItem[];
}

export class MonsoonSessionRegistry {
  private readonly entries = new Map<string, RegistryEntry>();

  constructor(private readonly acquireLease: SessionLeaseFactory) {}

  get(sessionId: string): MonsoonRunnerHandle | undefined {
    return this.claim(sessionId)?.runner;
  }

  claim(sessionId: string): TurnClaim | undefined {
    return this.entries.get(sessionId);
  }

  owns(sessionId: string, runner: MonsoonRunnerHandle, runId: string): boolean {
    return Boolean(this.match(sessionId, runner, runId));
  }

  private match(sessionId: string, runner: MonsoonRunnerHandle, runId: string): RegistryEntry | undefined {
    const entry = this.entries.get(sessionId);
    return entry?.runner === runner && entry.runId === runId ? entry : undefined;
  }

  reserve<T extends MonsoonRunnerHandle>(
    sessionId: string, agentId: string, runId: string, create: () => T,
  ): T | null {
    if (this.entries.has(sessionId)) return null;
    const release = this.acquireLease(agentId, sessionId);
    if (!release) return null;
    try {
      const runner = create();
      this.entries.set(sessionId, { runner, runId, phase: 'preparing', cancelled: false, settling: false,
        release, updatedAt: now() });
      return runner;
    } catch (error) {
      release();
      throw error;
    }
  }

  claimResume(sessionId: string, runner: MonsoonRunnerHandle, runId: string): boolean {
    const entry = this.entries.get(sessionId);
    if (entry?.runner !== runner || entry.phase !== 'human-input' || entry.settling || entry.cancelled
      || !runner.isSuspended() || runner.isBusy()) return false;
    entry.previousWaitingRunId = entry.runId;
    entry.runId = runId;
    this.mark(entry, 'preparing');
    return true;
  }

  markRunning(sessionId: string, runner: MonsoonRunnerHandle, runId: string): boolean {
    const entry = this.match(sessionId, runner, runId);
    if (!entry || entry.cancelled || entry.settling || entry.phase !== 'preparing') return false;
    delete entry.previousWaitingRunId;
    this.mark(entry, 'streaming');
    return true;
  }

  markWaiting(sessionId: string, runner: MonsoonRunnerHandle, runId: string): void {
    const entry = this.match(sessionId, runner, runId);
    if (!entry) return;
    entry.settling = false;
    this.mark(entry, 'human-input');
  }

  markModelWaiting(sessionId: string, runner: MonsoonRunnerHandle, runId: string, waiting: boolean): boolean {
    const entry = this.match(sessionId, runner, runId);
    const previous = waiting ? 'streaming' : 'delegation-waiting';
    if (!entry || entry.settling || entry.phase !== previous) return false;
    this.mark(entry, waiting ? 'delegation-waiting' : 'streaming');
    return true;
  }

  beginSettlement(sessionId: string, runner: MonsoonRunnerHandle, runId: string, allowWaiting = false): TurnClaim | undefined {
    const entry = this.match(sessionId, runner, runId);
    if (!entry || entry.settling
      || (!allowWaiting && entry.phase === 'human-input')) return undefined;
    entry.settling = true;
    return entry;
  }

  restoreSettlement(sessionId: string, claim: TurnClaim): void {
    const entry = this.match(sessionId, claim.runner, claim.runId);
    if (entry) entry.settling = false;
  }

  cancel(sessionId: string, runner: MonsoonRunnerHandle, runId: string): boolean {
    const entry = this.match(sessionId, runner, runId);
    if (!entry || entry.settling) return false;
    if (!entry.cancelled) {
      entry.cancelled = true;
      entry.runner.abort();
    }
    return true;
  }

  releasePreparation(sessionId: string, runner: MonsoonRunnerHandle, runId: string): void {
    const entry = this.match(sessionId, runner, runId);
    if (!entry || entry.settling || entry.phase !== 'preparing') return;
    if (!entry.cancelled && entry.previousWaitingRunId) {
      entry.runId = entry.previousWaitingRunId;
      delete entry.previousWaitingRunId;
      this.mark(entry, 'human-input');
    } else {
      this.clear(sessionId, runner, runId);
    }
  }

  clear(sessionId: string, runner: MonsoonRunnerHandle, runId: string): void {
    const entry = this.match(sessionId, runner, runId);
    if (!entry) return;
    this.entries.delete(sessionId);
    entry.release();
  }

  snapshot(): MonsoonRuntimeSnapshot {
    const items = [...this.entries.entries()].map(([sessionId, entry]) => ({
      operationId: sessionId,
      runId: entry.runId,
      agentId: entry.runner.getAgentId(),
      title: sessionId,
      status: entry.phase === 'human-input' || entry.phase === 'delegation-waiting' ? 'waiting' as const
        : entry.phase === 'preparing' ? 'queued' as const : 'running' as const,
      phase: entry.phase,
      updatedAt: entry.updatedAt,
    })).sort((left, right) => left.operationId.localeCompare(right.operationId));
    const revision = createHash('sha256').update(JSON.stringify(items)).digest('hex').slice(0, 16);
    return { revision, items };
  }

  stopAll(): void {
    const entries = [...this.entries.entries()];
    const errors: unknown[] = [];
    for (const [sessionId, entry] of entries) {
      try {
        this.cancel(sessionId, entry.runner, entry.runId);
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, '季风运行时关闭失败');
  }

  releaseAll(): void {
    for (const [sessionId, entry] of this.entries) this.clear(sessionId, entry.runner, entry.runId);
  }

  private mark(entry: RegistryEntry, phase: RegistryEntry['phase']): void {
    if (entry.phase === phase) return;
    entry.phase = phase;
    entry.updatedAt = now();
  }
}

function now(): string {
  return new Date().toISOString();
}
