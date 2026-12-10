import { belongsToExecution, type ExecutionIdentity } from './execution-visibility';

export interface WorkflowNodeStatus {
  busy: boolean;
  envelopePending: boolean;
  paused?: boolean;
  roundSource?: 'human' | 'envelope' | 'contact' | null;
  runId?: string;
  activity?: { kind: 'reasoning' | 'writing' | 'tool' | 'tool-returned'; tool?: string };
  outgoingDraft?: { entries: { id: string; text: string; truncated?: boolean }[]; totalEntries: number };
  humanGate?: { waiting: true; envelopeContent: string; arrivedAt: number };
  terminalOutcome?: 'completed' | 'stopped' | 'error';
  completedAt?: number;
}

export interface WorkflowNodeStatusSnapshot {
  workflowId?: string | null;
  executionId?: string | null;
  running: boolean;
  nodes?: Record<string, WorkflowNodeStatus>;
}

export interface WorkflowNodeFeedbackEvent {
  workflowId?: string;
  executionId?: string;
  nodeId?: string;
  scope?: string;
  type?: string;
  busy?: boolean;
  outcome?: string;
  runId?: string;
  source?: WorkflowNodeStatus['roundSource'];
  tool?: string;
}

/** Polling owns activity; only explicit node events can confirm a terminal result. */
export function mergeWorkflowNodeStatuses(
  current: Record<string, WorkflowNodeStatus>, snapshot: WorkflowNodeStatusSnapshot,
  identity: ExecutionIdentity, changedSinceRequest: ReadonlySet<string> = new Set(),
): Record<string, WorkflowNodeStatus> {
  if (!belongsToExecution(snapshot, identity)) return current;
  const incoming = snapshot.running ? snapshot.nodes ?? {} : {};
  const result: Record<string, WorkflowNodeStatus> = {};
  for (const id of new Set([...Object.keys(current), ...Object.keys(incoming)])) {
    const previous = current[id];
    if (changedSinceRequest.has(id) && previous) { result[id] = previous; continue; }
    const value = incoming[id];
    const active = activity(value);
    if (active.busy && previous?.activity && active.runId === previous.runId) active.activity = previous.activity;
    const terminal = active.busy ? undefined : previous?.terminalOutcome;
    result[id] = { ...active, ...(terminal ? { terminalOutcome: terminal,
      ...(terminal === 'completed' && previous.completedAt !== undefined ? { completedAt: previous.completedAt } : {}),
    } : {}) };
  }
  return result;
}

export function applyWorkflowNodeFeedback(
  current: Record<string, WorkflowNodeStatus>, event: WorkflowNodeFeedbackEvent,
  identity: ExecutionIdentity, now: number,
): Record<string, WorkflowNodeStatus> {
  if (!belongsToExecution(event, identity) || !event.nodeId
    || (event.scope && event.scope !== 'agent' && event.scope !== 'meeting')) return current;
  const previous = current[event.nodeId];
  const base = activity(previous, false);
  if (event.type === 'round-start') {
    return { ...current, [event.nodeId]: { ...base, busy: true, ...(event.source ? { roundSource: event.source } : {}),
      ...(event.runId ? { runId: event.runId } : {}) } };
  }
  if (event.type === 'connected' && event.busy === true && !previous?.busy) {
    return { ...current, [event.nodeId]: { ...base, busy: true } };
  }
  if (event.type === 'paused') {
    return { ...current, [event.nodeId]: { ...base, busy: false, paused: true } };
  }
  const kind = event.type === 'reasoning' ? 'reasoning' : event.type === 'token' || event.type === 'answer' ? 'writing'
    : event.type === 'tool-call' ? 'tool' : event.type === 'tool-result' ? 'tool-returned' : undefined;
  if (event.scope === 'agent' && previous?.busy && kind) {
    const tool = kind === 'tool' || kind === 'tool-returned' ? event.tool : undefined;
    if (previous.activity?.kind === kind && previous.activity.tool === tool) return current;
    return { ...current, [event.nodeId]: { ...previous, activity: { kind, tool } } };
  }
  const outcome = event.type === 'error' ? 'error' : event.type === 'done' ? event.outcome : undefined;
  if (outcome !== 'completed' && outcome !== 'stopped' && outcome !== 'error') return current;
  if (previous?.terminalOutcome === outcome && !previous.busy) return current;
  return { ...current, [event.nodeId]: { ...base, busy: false, terminalOutcome: outcome,
    ...(outcome === 'completed' ? { completedAt: now } : {}),
  } };
}

function activity(value?: WorkflowNodeStatus, keepDraft = true): WorkflowNodeStatus {
  return { busy: Boolean(value?.busy), envelopePending: Boolean(value?.envelopePending),
    ...(value?.paused ? { paused: true } : {}),
    ...(value?.roundSource ? { roundSource: value.roundSource } : {}),
    ...(value?.runId ? { runId: value.runId } : {}),
    ...(keepDraft && value?.outgoingDraft ? { outgoingDraft: value.outgoingDraft } : {}),
    ...(value?.humanGate ? { humanGate: value.humanGate } : {}) };
}
