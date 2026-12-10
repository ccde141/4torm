import { FrameworkError } from '../shared/framework-error.js';
import { appendReport, conflict, entry, requiredText, snapshot, step } from './state.js';
import { delegationError, type StoredDelegation } from './store.js';
import type { DelegationOptions } from './types.js';

export type DelegationChange = (
  id: string,
  update: (record: StoredDelegation) => StoredDelegation | Promise<StoredDelegation>,
  afterCommit?: (record: StoredDelegation) => void,
) => Promise<StoredDelegation>;

const toolSummaryLimit = 8192;

export function createDelegationExecutor({ run, read, change }: {
  run: DelegationOptions['run'];
  read(id: string): Promise<StoredDelegation>;
  change: DelegationChange;
}) {
  const active = new Map<string, AbortController>();
  const work = new Set<Promise<void>>();
  let disposed = false;

  function stale() {
    return delegationError('DELEGATION_TURN_STALE', 'cancelled', '委托此轮执行已结束或被新指令替代');
  }

  function interrupt(id: string) {
    active.get(id)?.abort(stale());
  }

  function start(id: string) {
    if (disposed || active.has(id)) return;
    const running = execute(id).catch(error => {
      console.error(`委托 ${id} 执行状态持久化失败`, error);
    });
    work.add(running);
    void running.then(() => work.delete(running));
  }

  async function execute(id: string) {
    const controller = new AbortController();
    const started = await change(id, record => {
      if (disposed || active.has(id) || record.status !== 'queued') return record;
      return step(record, { status: 'running' });
    }, () => active.set(id, controller));
    if (active.get(id) !== controller) return;
    const generation = started.generation;

    function assertCurrent(record: StoredDelegation) {
      controller.signal.throwIfAborted();
      if (active.get(id) !== controller || record.generation !== generation || record.status !== 'running') throw stale();
    }

    let failure: string | undefined;
    try {
      assertCurrent(await read(id));
      await run({
        record: snapshot(started),
        generation,
        signal: controller.signal,
        guard: async () => assertCurrent(await read(id)),
        readCurrent: async () => {
          const record = await read(id);
          assertCurrent(record);
          return snapshot(record);
        },
        checkpoint: async (baseRevision, contextSummary) => {
          await change(id, record => {
            assertCurrent(record);
            if (!Number.isSafeInteger(baseRevision) || baseRevision > record.revision
              || baseRevision < (record.contextBaseRevision ?? 0)) throw conflict('委托上下文版本已变化');
            return step(record, { contextBaseRevision: baseRevision, contextSummary });
          });
        },
        noteModelFallback: async (modelFallback, text) => {
          await change(id, record => {
            assertCurrent(record);
            if (record.modelFallback?.configuredModel === modelFallback.configuredModel
              && record.modelFallback.callerModelKey === modelFallback.callerModelKey) return record;
            const reported = appendReport(record, {
              kind: 'information', text, sender: { role: 'coordinator', agentId: `coordinator:${record.feature}` },
            });
            return { ...reported, modelFallback };
          });
        },
        reserveResourceCreation: async () => {
          await change(id, record => {
            assertCurrent(record);
            if (record.access !== 'organize' || record.resourceId || record.selectedResourceId || record.resourceCreationPending) {
              throw conflict('资源已绑定或上一次创建结果待核对');
            }
            return step(record, { resourceCreationPending: true });
          });
        },
        bindResource: async (value, created) => {
          const resourceId = requiredText(value, 'resourceId');
          await change(id, record => {
            // A confirmed creation remains a fact even if an instruction arrived while it was settling.
            if (!created || !record.resourceCreationPending) assertCurrent(record);
            const bound = record.resourceId ?? record.selectedResourceId;
            if (bound === resourceId) return record;
            if (record.access !== 'organize' || bound) throw conflict('此委托已绑定其他资源或不支持绑定');
            if (created && !record.resourceCreationPending) throw conflict('此委托没有待登记的新建记录');
            if (!created && record.resourceCreationPending) throw conflict('上一次创建结果待核对，暂不能绑定其他资源');
            return step(record, { selectedResourceId: resourceId, resourceCreationPending: undefined });
          });
        },
        report: async input => {
          await change(id, record => {
            // A report already in flight may be held over a pause, within the same generation.
            const held = !disposed && active.get(id) === controller && record.generation === generation
              && record.status === 'paused' && record.resumeStatus === 'queued';
            if (!held) assertCurrent(record);
            return appendReport(record, input);
          });
        },
        remember: async ({ tool, summary }) => {
          const input = {
            tool: requiredText(tool, 'tool'),
            summary: requiredText(summary, 'summary').slice(0, toolSummaryLimit),
          };
          const saved = await change(id, record => step(record, {
            toolResults: [...record.toolResults, { ...entry(record, generation), ...input }],
          }));
          return saved.revision;
        },
      });
    } catch (error) {
      failure = error instanceof FrameworkError ? error.data.message : '统筹执行异常，检查已发出的操作后可沿原委托补充指令。';
    }

    try {
      await change(id, record => {
        if (disposed || controller.signal.aborted || record.generation !== generation || record.status !== 'running') return record;
        if (failure !== undefined) return appendReport(record, { kind: 'failure', text: failure });
        if (record.events.some(event => event.kind === 'wake' && event.revision > started.revision)) {
          return step(record, { status: 'queued', generation: generation + 1 });
        }
        return step(record, { status: 'waiting' });
      });
    } finally {
      active.delete(id);
      start(id);
    }
  }

  async function dispose() {
    disposed = true;
    for (const id of active.keys()) interrupt(id);
    await Promise.all(work);
  }

  return { start, interrupt, dispose };
}
