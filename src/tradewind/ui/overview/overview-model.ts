import type { CollaborationProbeItem } from '../../../api/collaboration';
import type { OperationalTone } from '../../../components/common/ControlPrimitives';
import type { WorkflowSidebarItem } from '../workspace/workspace-types';
import type { CoordinatorCall, CoordinatorCallPage, CoordinatorState, OverviewRun } from './overview-client';

const activeStatuses = new Set(['queued', 'running', 'waiting']);
const coordinatorPriority: Record<CoordinatorState, number> = {
  running: 0, queued: 1, question: 2, waiting: 3, paused: 4, failed: 5, delivery: 6, completed: 7,
};

export function traceCandidate(items: readonly CoordinatorCall[]): CoordinatorCall | undefined {
  return items.reduce<CoordinatorCall | undefined>((best, item) =>
    !best || coordinatorPriority[item.state] < coordinatorPriority[best.state] ? item : best, undefined);
}

export function coordinatorActivity(counts?: CoordinatorCallPage['counts']) {
  if (!counts) return { key: 'tradewind.overview.coordinatorUnconfirmed', tone: 'idle' } as const;
  if (counts.running) return { key: 'tradewind.overview.coordinatorWorking', tone: 'working' } as const;
  if (counts.pending) return { key: 'tradewind.overview.coordinatorAttention', tone: 'attention' } as const;
  return { key: 'tradewind.overview.coordinatorIdle', tone: 'ready' } as const;
}

export function statusTone(status: CoordinatorState | OverviewRun['status']): OperationalTone {
  if (status === 'queued' || status === 'running') return 'working';
  if (status === 'waiting' || status === 'question' || status === 'paused') return 'attention';
  if (status === 'failed' || status === 'crashed') return 'error';
  if (status === 'completed' || status === 'delivery') return 'success';
  return 'idle';
}

export function projectWorkflowActivity(probes: readonly CollaborationProbeItem[], workflows: readonly WorkflowSidebarItem[]) {
  const names = new Map(workflows.map(workflow => [workflow.workflowId, workflow.name]));
  const live = probes.flatMap(item => {
    if (item.parentOperationId || !activeStatuses.has(item.status)) return [];
    const status = item.status as 'queued' | 'running' | 'waiting';
    return [{ ...item, status, workflowName: names.get(item.operationId) ?? item.title }];
  });
  const active = new Map(live.map(item => [item.operationId, item]));
  const attention = probes.flatMap(item => {
    const workflowId = item.parentOperationId;
    const owner = workflowId ? active.get(workflowId) : undefined;
    if (!workflowId || !owner || item.status !== 'waiting') return [];
    const kind = item.phase === 'human-gate' ? 'gate' : item.phase === 'agent-paused' ? 'pausedNode'
      : item.phase?.startsWith('meeting-') ? 'meeting' : null;
    const scope = `node:${workflowId}:`;
    if (!kind || !item.operationId.startsWith(scope)) return [];
    return [{ item, workflowId, kind, nodeId: item.operationId.slice(scope.length), workflowName: owner.workflowName }] as const;
  });
  const revision = probes.filter(item => !item.parentOperationId)
    .map(item => `${item.operationId}:${item.runId ?? ''}:${item.status}`).join('|');
  return { live, attention, revision, names };
}
