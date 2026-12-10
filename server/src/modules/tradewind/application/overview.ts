import type { RunIdentity, TradewindHistoryPort, WorkflowRunSummary } from './history-port.js';
import type { TradewindRecoveryPort } from './recovery-port.js';
import type { TradewindWorkflowStore } from './workflow-store.js';

interface OverviewRun extends WorkflowRunSummary {
  workflowName?: string;
  outputSummary?: string;
  canResume?: boolean;
}

export function createTradewindOverview(store: Pick<TradewindWorkflowStore, 'list'>,
  history: Pick<TradewindHistoryPort, 'list'>, recovery: Pick<TradewindRecoveryPort, 'read'>,
  summarizeOutput: (identity: RunIdentity) => Promise<string | undefined>) {
  return async function recentRuns(limit: number) {
    const workflows = await store.list();
    const names = new Map(workflows.map(workflow => [workflow.workflowId, workflow.name]));
    const pages = [];
    for (let start = 0; start < workflows.length; start += 8) {
      pages.push(...await Promise.all(workflows.slice(start, start + 8)
        .map(({ workflowId }) => history.list({ workflowId, limit: limit + 1 }))));
    }
    const recent = pages.flatMap(page => page.items).filter(run => run.status !== 'running').sort((a, b) =>
      b.startTime.localeCompare(a.startTime) || b.executionId.localeCompare(a.executionId)).slice(0, limit);
    const items: OverviewRun[] = [];
    for (let start = 0; start < recent.length; start += 4) {
      items.push(...await Promise.all(recent.slice(start, start + 4).map(async run => {
        const summary = { ...run, workflowName: names.get(run.workflowId) };
        if (run.status === 'crashed') {
          return { ...summary, canResume: (await recovery.read(run).catch(() => undefined))?.canResume };
        }
        if (run.status === 'completed') return { ...summary, outputSummary: await summarizeOutput(run).catch(() => undefined) };
        return summary;
      })));
    }
    return { items };
  };
}
