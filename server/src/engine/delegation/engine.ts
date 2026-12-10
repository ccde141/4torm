import { createHash, randomBytes } from 'node:crypto';
import { createDelegationExecutor, type DelegationChange } from './executor.js';
import {
  findHandoff, finishHandoff, handoffsBlockAcceptance, normalizeHandoff, normalizeHandoffFinish,
  normalizeOperation, recordHandoffOperation, recoverHandoffs, reserveHandoff,
} from './handoffs.js';
import {
  appendReport, conflict, entry, hasWakeAfter, normalizeOwner, normalizeReceipts, normalizeScope,
  optionalRequestId, ownerKey, requiredText, sameScope, snapshot, step,
} from './state.js';
import { createDelegationStore, delegationError, missingDelegation, type StoredDelegation } from './store.js';
import type { DelegationEngine, DelegationEvent, DelegationNotice, DelegationOptions, DelegationOwner, DelegationRecord, DelegationSignal } from './types.js';

type NoticeListener = (notice: DelegationNotice) => void;
type ScopedListeners = Map<string, Set<NoticeListener>>;
const defaultWaitTimeoutMs = 30_000;
const interruptedMessage = '服务重启中断了统筹执行。此前发出的操作可能已经生效，请核对回执后沿原委托续办。';

function assertRevision(revision: number) {
  if (!Number.isSafeInteger(revision) || revision < 0) {
    throw delegationError('DELEGATION_INVALID_REVISION', 'validation', '委托版本必须是非负整数');
  }
}

function assertOwner(record: StoredDelegation, owner: DelegationOwner) {
  if (ownerKey(record.owner) !== ownerKey(owner)) throw missingDelegation();
}

function observerKeys(record: StoredDelegation) {
  const keys = new Set([ownerKey(record.owner)]);
  if (record.initiator) keys.add(ownerKey(record.initiator));
  return keys;
}

function subscribeScope(listeners: ScopedListeners, owner: DelegationOwner, listener: NoticeListener) {
  const key = ownerKey(normalizeOwner(owner));
  const scoped = listeners.get(key) ?? new Set();
  listeners.set(key, scoped);
  scoped.add(listener);
  return () => {
    scoped.delete(listener);
    if (scoped.size === 0 && listeners.get(key) === scoped) listeners.delete(key);
  };
}

export function createDelegationEngine(options: DelegationOptions): DelegationEngine {
  const store = createDelegationStore(options.dataDir);
  const listeners: ScopedListeners = new Map();
  const observers: ScopedListeners = new Map();
  const pendingNotices = new Set<Promise<void>>();
  const shutdown = new AbortController();
  let initialization: Promise<void> | undefined;

  async function read(id: string): Promise<StoredDelegation> {
    const record = await store.read(id);
    if (!record) throw missingDelegation();
    return record;
  }

  function notify(listener: NoticeListener, notice: DelegationNotice) {
    function log(error: unknown) { console.error(`发送委托 ${notice.record.id} 更新失败`, error); }
    try {
      const pending = Promise.resolve(listener(structuredClone(notice))).catch(log);
      pendingNotices.add(pending);
      void pending.then(() => pendingNotices.delete(pending));
    } catch (error) {
      log(error);
    }
  }

  function publish(next: StoredDelegation, previous?: StoredDelegation) {
    const latest = next.reports.at(-1);
    const report = latest?.revision === next.revision ? latest : undefined;
    const wake = next.reports.some(item => item.wakeRevision === next.revision)
      || (previous?.status === 'paused' && hasWakeAfter(next, next.acknowledgedRevision));
    const notice = { record: snapshot(next), report, wake };
    if (options.onChange) notify(options.onChange, notice);
    for (const listener of listeners.get(ownerKey(next.owner)) ?? []) notify(listener, notice);
    if (observers.size > 0) {
      const observation = { ...notice, wake: false };
      for (const key of observerKeys(next)) {
        for (const listener of observers.get(key) ?? []) notify(listener, observation);
      }
    }
  }

  const change: DelegationChange = (id, update, afterCommit) => store.serialize(id, async () => {
    const previous = await read(id);
    const next = await update(previous);
    if (next !== previous) {
      await store.write(next);
      afterCommit?.(next);
      publish(next, previous);
    }
    return next;
  });

  const executor = createDelegationExecutor({ run: options.run, read, change });

  function initialize() {
    shutdown.signal.throwIfAborted();
    initialization ??= (async () => {
      await store.initialize();
      for (const id of await store.ids()) {
        await change(id, record => {
          const recovered = recoverHandoffs(record);
          return recovered.status === 'queued' || recovered.status === 'running'
            ? appendReport(recovered, { kind: 'failure', text: interruptedMessage })
            : recovered;
        });
      }
    })().catch(error => { initialization = undefined; throw error; });
    return initialization;
  }

  async function ownerChange(
    rawOwner: DelegationOwner,
    id: string,
    update: (record: StoredDelegation) => StoredDelegation | Promise<StoredDelegation>,
    interrupt = false,
  ) {
    const owner = normalizeOwner(rawOwner);
    await initialize();
    const next = await change(id, record => {
      shutdown.signal.throwIfAborted();
      assertOwner(record, owner);
      return update(record);
    }, interrupt ? () => executor.interrupt(id) : undefined);
    if (next.status === 'queued') executor.start(id);
    return snapshot(next);
  }

  async function receiveSignal(id: string, kind: DelegationEvent['kind'], input: DelegationSignal) {
    const sourceId = requiredText(input.sourceId, 'sourceId');
    const text = requiredText(input.text, 'text');
    const receiptIds = normalizeReceipts(input.receiptIds);
    const generation = input.generation;
    await initialize();
    const next = await change(id, record => {
      shutdown.signal.throwIfAborted();
      if (generation !== undefined) {
        assertRevision(generation);
        if (generation === 0 || generation > record.generation) throw conflict('委托信号的执行代次不存在');
      }
      if (record.events.some(event => event.sourceId === sourceId && event.kind === kind)) return record;
      const event = { ...entry(record, generation), kind, sourceId, text, receiptIds };
      const events = [...record.events, event];
      const status = record.status === 'paused' ? record.resumeStatus : record.status;
      const canFail = status === 'queued' || status === 'running' || status === 'waiting';
      if (kind === 'failure' && canFail && event.generation === record.generation) {
        return appendReport({ ...record, events }, { kind: 'failure', text, receiptIds });
      }
      if (kind === 'wake' && status === 'waiting') {
        return record.status === 'paused'
          ? step(record, { events, resumeStatus: 'queued' })
          : step(record, { events, status: 'queued', generation: record.generation + 1 });
      }
      return step(record, { events });
    }, record => {
      if (record.status === 'failed') executor.interrupt(id);
    });
    if (next.status === 'queued') executor.start(id);
    return snapshot(next);
  }

  async function inspect(rawOwner: DelegationOwner, id: string) {
    const owner = normalizeOwner(rawOwner);
    await initialize();
    // Windows can briefly hide a destination while another operation replaces it.
    const record = await store.serialize(id, () => read(id));
    assertOwner(record, owner);
    return snapshot(record);
  }

  async function listRecords() {
    await initialize();
    const records = await Promise.all((await store.ids()).map(read));
    return records.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || left.id.localeCompare(right.id));
  }

  const subscribe: DelegationEngine['subscribe'] = (owner, listener) => subscribeScope(listeners, owner, listener);

  const wait: DelegationEngine['wait'] = async (owner, id, { afterRevision, timeoutMs = defaultWaitTimeoutMs, signal }) => {
    assertRevision(afterRevision);
    if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) {
      throw delegationError('DELEGATION_INVALID_TIMEOUT', 'validation', '委托等待时长必须是有效的正整数');
    }
    const waitSignal = signal ? AbortSignal.any([signal, shutdown.signal]) : shutdown.signal;
    waitSignal.throwIfAborted();
    const hasPendingWake = (record: DelegationRecord) => hasWakeAfter(record, Math.max(afterRevision, record.acknowledgedRevision));
    const isReady = (record: DelegationRecord) => hasPendingWake(record) || record.status === 'completed';
    let changed: boolean;
    let timedOut = false;
    let resolveWait = () => {};
    const onChange = () => { changed = true; resolveWait(); };
    const unsubscribe = subscribe(owner, ({ record }) => {
      if (record.id === id && isReady(record)) onChange();
    });
    waitSignal.addEventListener('abort', onChange, { once: true });
    const timeout = setTimeout(() => { timedOut = true; onChange(); }, timeoutMs);
    try {
      for (;;) {
        changed = false;
        const record = await inspect(owner, id);
        waitSignal.throwIfAborted();
        const ready = isReady(record);
        if (ready || timedOut) return { record, wake: hasPendingWake(record), timedOut: !ready };
        if (!changed) await new Promise<void>(resolve => { resolveWait = resolve; });
      }
    } finally {
      clearTimeout(timeout);
      waitSignal.removeEventListener('abort', onChange);
      unsubscribe();
    }
  };

  return {
    initialize,
    async create(rawOwner, input) {
      const owner = normalizeOwner(rawOwner);
      const requestedInitiator = input.initiator === undefined ? owner : normalizeOwner(input.initiator);
      const initiatorKey = ownerKey(requestedInitiator);
      const initiator = initiatorKey === ownerKey(owner) ? undefined : requestedInitiator;
      const feature = requiredText(input.feature, 'feature');
      const objective = requiredText(input.objective, 'objective');
      const requestId = optionalRequestId(input.requestId);
      const scope = normalizeScope(input);
      const key = requestId
        ? createHash('sha256').update(JSON.stringify([ownerKey(owner), requestId])).digest('hex')
        : randomBytes(32).toString('hex');
      const id = `d-${key}`;
      await initialize();
      const record = await store.serialize(id, async () => {
        shutdown.signal.throwIfAborted();
        const existing = await store.read(id);
        if (existing) {
          assertOwner(existing, owner);
          if (existing.feature !== feature || existing.objective !== objective || existing.requestId !== requestId) {
            throw conflict('这次发起请求已绑定到另一项目标');
          }
          if (ownerKey(existing.initiator ?? existing.owner) !== initiatorKey) throw conflict('这次发起请求已绑定到其他发起方');
          const original = existing.initialActions === undefined ? existing
            : { ...existing, actions: existing.initialActions ?? undefined };
          if (!sameScope(original, scope)) throw conflict('这次发起请求已绑定到不同的委托权限范围');
          return existing;
        }
        const createdAt = new Date().toISOString();
        const callerModelKey = await options.resolveCallerModel?.(requestedInitiator);
        shutdown.signal.throwIfAborted();
        const next: StoredDelegation = {
          id, version: 1, owner, ...(initiator ? { initiator } : {}), feature, objective, requestId, ...scope, generation: 1, revision: 1,
          acknowledgedRevision: 0, status: 'queued', commands: [], reports: [], events: [], toolResults: [],
          handoffs: [], callerModelKey, createdAt, updatedAt: createdAt,
        };
        await store.write(next);
        publish(next);
        return next;
      });
      if (record.status === 'queued') executor.start(id);
      return snapshot(record);
    },
    async instruct(owner, id, input) {
      const text = requiredText(input.text, 'text');
      const requestId = optionalRequestId(input.requestId);
      const contextMode = input.contextMode ?? 'keep';
      const allowExecution = input.allowExecution === true;
      const allowAdminister = input.allowAdminister === true;
      if (!['keep', 'refresh', 'clear'].includes(contextMode)) {
        throw delegationError('DELEGATION_INVALID_INPUT', 'validation', '委托上下文处理方式无效');
      }
      if (options.resolveCallerModel) await inspect(owner, id);
      const callerModelKey = await options.resolveCallerModel?.(normalizeOwner(owner));
      return ownerChange(owner, id, async record => {
        const existing = requestId && record.commands.find(command => command.requestId === requestId);
        if (existing) {
          if (existing.text !== text || (existing.contextMode ?? 'keep') !== contextMode
            || Boolean(existing.allowExecution) !== allowExecution || Boolean(existing.allowAdminister) !== allowAdminister) {
            throw conflict('这次指令请求已绑定到另一条指令');
          }
          return record;
        }
        if (record.status === 'completed') throw conflict('已验收的委托不能追加指令');
        let actionPatch: Partial<StoredDelegation> = {};
        if (allowExecution || allowAdminister) {
          if (!options.expandActionGrants || record.initiator
            || (record.access !== 'organize' && record.access !== 'configure')) {
            throw delegationError('DELEGATION_GRANT_EXPANSION_FORBIDDEN', 'permission', '当前委托不能追加执行或管理授权');
          }
          const additions = await options.expandActionGrants(snapshot(record), { allowExecution, allowAdminister });
          if (additions.length) actionPatch = {
            initialActions: record.initialActions === undefined ? record.actions ?? null : record.initialActions,
            actions: [...new Set([...(record.actions ?? []), ...additions])].sort(),
          };
        }
        const generation = record.generation + 1;
        const command = { ...entry(record, generation), text, requestId, contextMode,
          ...(allowExecution && { allowExecution: true as const }), ...(allowAdminister && { allowAdminister: true as const }) };
        const paused = record.status === 'paused';
        return step(record, {
          ...actionPatch, generation, commands: [...record.commands, command],
          ...(options.resolveCallerModel ? { callerModelKey } : {}),
          modelFallback: undefined,
          ...(contextMode === 'clear' ? { contextSummary: undefined, contextBaseRevision: record.revision } : {}),
          status: paused ? 'paused' : 'queued', resumeStatus: paused ? 'queued' : undefined,
        });
      }, true);
    },
    inspect,
    async list(rawOwner) {
      const key = ownerKey(normalizeOwner(rawOwner));
      return (await listRecords()).filter(record => ownerKey(record.owner) === key).map(snapshot);
    },
    async listObserved(observer) {
      const key = ownerKey(normalizeOwner(observer));
      return (await listRecords()).filter(record => observerKeys(record).has(key)).map(snapshot);
    },
    async listOpen() {
      return (await listRecords()).filter(record => record.status !== 'completed').map(snapshot);
    },
    wait,
    subscribe,
    subscribeObserved: (observer, listener) => subscribeScope(observers, observer, listener),
    pause: (owner, id) => ownerChange(owner, id, record => {
      if (record.status === 'paused') return record;
      if (record.status === 'completed') throw conflict('已验收的委托不能暂停');
      const resumeStatus = record.status === 'running' ? 'queued' : record.status;
      return step(record, { status: 'paused', resumeStatus });
    }, true),
    resume: (owner, id) => ownerChange(owner, id, record => {
      if (record.status !== 'paused') return record;
      const status = record.resumeStatus!;
      const revision = record.revision + 1;
      const reports = record.reports.map(report => report.kind !== 'information' && report.wakeRevision === undefined
        ? { ...report, wakeRevision: revision }
        : report);
      return step(record, {
        status, resumeStatus: undefined, reports,
        generation: status === 'queued' ? record.generation + 1 : record.generation,
      });
    }),
    accept: (owner, id) => ownerChange(owner, id, record => {
      if (record.status === 'completed') return record;
      if (record.status !== 'delivery') throw conflict('委托需提交交付汇报后方可验收');
      if (handoffsBlockAcceptance(record)) throw conflict('跨区交接尚未成功结算，当前不能验收');
      return step(record, { status: 'completed', acceptance: { timestamp: new Date().toISOString(), revision: record.revision + 1 } });
    }),
    async claimHandoff(owner, id, input, rejectedRevision) {
      const normalized = normalizeHandoff(input);
      let claimed = false;
      const record = await ownerChange(owner, id, previous => {
        const next = reserveHandoff(previous, normalized, rejectedRevision);
        claimed = next !== previous;
        return next;
      });
      return { handoff: findHandoff(record, normalized.handoffId), claimed };
    },
    async recordHandoffOperation(owner, id, handoffId, operation) {
      const key = requiredText(handoffId, 'handoffId');
      const normalized = normalizeOperation(operation);
      const record = await ownerChange(owner, id, previous => recordHandoffOperation(previous, key, normalized));
      return findHandoff(record, key);
    },
    async finishHandoff(owner, id, handoffId, input) {
      const key = requiredText(handoffId, 'handoffId');
      const normalized = normalizeHandoffFinish(input);
      const record = await ownerChange(owner, id, previous => finishHandoff(previous, key, normalized));
      return findHandoff(record, key);
    },
    async reportHandoffWaiting(owner, id, handoffId, receiptId, text) {
      await ownerChange(owner, id, record => {
        const handoff = findHandoff(record, handoffId);
        if (!handoff.operation || (handoff.status !== 'running' && handoff.status !== 'unconfirmed')
          || record.reports.some(report => report.handoffId === handoffId && report.receiptIds.includes(receiptId))) return record;
        return appendReport(record, { kind: 'question', text, receiptIds: [receiptId], handoffId,
          sourceFeature: handoff.target.feature }, true);
      });
    },
    acknowledge: (owner, id, revision) => ownerChange(owner, id, record => {
      assertRevision(revision);
      if (revision <= record.acknowledgedRevision) return record;
      if (!record.reports.some(report => report.wakeRevision === revision)) throw conflict('该版本没有可以确认接收的汇报');
      return step(record, { acknowledgedRevision: revision });
    }),
    wake: (id, input) => receiveSignal(id, 'wake', input),
    fail: (id, input) => receiveSignal(id, 'failure', input),
    async dispose() {
      shutdown.abort(delegationError('DELEGATION_CLOSED', 'cancelled', '委托引擎已关闭'));
      await Promise.allSettled([executor.dispose(), initialization]);
      await store.drain();
      await Promise.all(pendingNotices);
      listeners.clear();
      observers.clear();
    },
  };
}
