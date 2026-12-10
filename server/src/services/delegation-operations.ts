import type { CollaborationActor, CollaborationContext, OperationIdentity } from '../engine/collaboration/contracts.js';
import { type CollaborationReceipt, CollaborationReceiptStore } from '../engine/collaboration/receipts.js';
import type { CollaborationRouter } from '../engine/collaboration/router.js';
import type { DelegationEngine } from '../engine/delegation/public.js';
import { frameworkErrorFromUnknown } from '../engine/shared/framework-error.js';

type Source = OperationIdentity & { delegationId: string; feature: string };
export type DelegationOperationObserver = (receipt: CollaborationReceipt, unavailableCode?: string) => Promise<void>;
type Watch = {
  source: Source;
  context: CollaborationContext;
  receipt: CollaborationReceipt;
  remove?: () => void;
  timer?: ReturnType<typeof setTimeout>;
  task?: Promise<void>;
  changed: boolean;
  failures: number;
  observer?: DelegationOperationObserver;
};

export class DelegationOperations {
  private readonly watches = new Map<string, Watch>();
  private readonly shutdown = new AbortController();

  constructor(private readonly router: CollaborationRouter, private readonly engine: DelegationEngine,
    private readonly receipts: CollaborationReceiptStore, private readonly recheckMs = 15_000) {}

  async track(delegationId: string, feature: string, operation: OperationIdentity, actor: CollaborationActor,
    observer?: DelegationOperationObserver) {
    const source = { ...operation, delegationId, feature };
    const context = this.context(source, actor);
    const receipt = await this.receipts.issue(source, context);
    this.attach(receipt, context, observer);
    if (observer && (!requiresWatch(receipt) || receipt.fact.status === 'waiting')) await observer(receipt);
    else if (!observer && receipt.fact.status === 'waiting') await this.reportChange(receipt);
    return receipt;
  }

  hasPending(delegationId: string, feature: string): boolean {
    return [...this.watches.values()].some(watch => watch.source.delegationId === delegationId && watch.source.feature === feature);
  }

  async restore(delegationId: string, omit: (source: Source) => boolean = () => false): Promise<void> {
    const latest = new Map<string, CollaborationReceipt>();
    const monitored = new Set<string>();
    for (const receipt of await this.receipts.list(delegationId)) {
      if (omit(receipt)) continue;
      const key = watchKey(receipt);
      latest.set(key, receipt);
      if (requiresWatch(receipt)) monitored.add(key);
    }
    for (const [key, source] of latest) {
      if (!monitored.has(key)) continue;
      const context = this.context(source);
      const receipt = await this.receipts.issue(source, context);
      if (requiresWatch(receipt)) this.attach(receipt, context);
      if (receipt.fact.status === 'waiting' || !requiresWatch(receipt)) await this.reportChange(receipt);
    }
  }

  forget(delegationId: string) {
    for (const [key, watch] of this.watches) {
      if (watch.source.delegationId === delegationId) this.remove(key, watch);
    }
  }

  async dispose() {
    this.shutdown.abort();
    const watches = [...this.watches];
    for (const [key, watch] of watches) this.remove(key, watch);
    await Promise.allSettled(watches.map(([, watch]) => watch.task));
  }

  private attach(receipt: CollaborationReceipt, context: CollaborationContext, observer?: DelegationOperationObserver) {
    const key = watchKey(receipt);
    if (this.shutdown.signal.aborted || !requiresWatch(receipt) || this.watches.has(key)) return;
    const { feature, delegationId, operationId, runId } = receipt;
    const watch: Watch = { source: { feature, delegationId, operationId, runId }, context, receipt,
      failures: 0, changed: false, observer };
    const notify = () => this.check(key, watch);
    this.watches.set(key, watch);
    try { watch.remove = this.router.subscribeOperation(feature, { operationId, runId }, context, notify); }
    catch (error) { this.remove(key, watch); throw error; }
    // Re-read after subscription so a status transition during receipt creation is observed.
    notify();
  }

  private check(key: string, watch: Watch) {
    if (this.watches.get(key) !== watch) return;
    clearTimeout(watch.timer);
    if (watch.task) { watch.changed = true; return; }
    watch.task = this.refresh(key, watch).catch(error => {
      console.error('[delegation] 无法记录下游状态', watch.source.delegationId,
        frameworkErrorFromUnknown(error, 'delegation.operation').code);
    }).finally(() => {
      watch.task = undefined;
      if (this.watches.get(key) !== watch) return;
      if (watch.changed) { watch.changed = false; this.check(key, watch); }
      else {
        watch.timer = setTimeout(() => this.check(key, watch), this.recheckMs);
        watch.timer.unref();
      }
    });
  }

  private async refresh(key: string, watch: Watch) {
    let receipt: CollaborationReceipt;
    try { receipt = await this.receipts.issue(watch.source, watch.context); }
    catch (error) {
      if (this.watches.get(key) !== watch || ++watch.failures < 3) return;
      const failure = frameworkErrorFromUnknown(error, 'delegation.operation');
      if (watch.observer) await watch.observer(watch.receipt, failure.code);
      else await this.engine.wake(watch.source.delegationId, {
        sourceId: `${watch.receipt.id}:unavailable`, receiptIds: [watch.receipt.id],
        text: `下游运行状态持续无法核验（${failure.code}），原句柄与最近回执已保留。`,
      });
      this.remove(key, watch);
      return;
    }
    if (this.watches.get(key) !== watch) return;
    watch.failures = 0;
    const before = watch.receipt.fact;
    const now = receipt.fact;
    if (!requiresWatch(receipt) || (now.status === 'waiting'
      && (before.status !== now.status || before.waitingReason !== now.waitingReason))) {
      if (watch.observer) await watch.observer(receipt);
      else await this.reportChange(receipt);
    }
    watch.receipt = receipt;
    if (!requiresWatch(receipt)) this.remove(key, watch);
  }

  private reportChange(receipt: CollaborationReceipt) {
    const { fact } = receipt;
    const detail = fact.waitingReason ?? fact.errorMessage ?? fact.resultSummary;
    return this.engine.wake(receipt.delegationId, {
      sourceId: receipt.id, receiptIds: [receipt.id],
      text: `来源 ${receipt.feature}，运行 ${receipt.runId}，状态 ${fact.status}${detail ? `：${detail}` : ''}`,
    });
  }

  private context(source: Source, actor?: CollaborationActor): CollaborationContext {
    return {
      actor: actor ?? { type: 'system', id: 'feature-delegation', actingAs: 'system' },
      audience: 'agent', enabledFeatures: new Set([source.feature]), permissions: new Set(['observe']),
      requestId: source.delegationId, signal: this.shutdown.signal,
    };
  }

  private remove(key: string, watch: Watch) {
    if (this.watches.get(key) !== watch) return;
    this.watches.delete(key);
    clearTimeout(watch.timer);
    watch.remove?.();
  }
}

function requiresWatch({ fact }: CollaborationReceipt) {
  return fact.status === 'running' || fact.status === 'queued' || fact.status === 'waiting';
}

function watchKey({ delegationId, feature, operationId, runId }: Source) {
  return JSON.stringify([delegationId, feature, operationId, runId]);
}
