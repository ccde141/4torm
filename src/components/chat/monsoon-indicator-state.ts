import type { CollaborationProbeItem } from '../../api/collaboration';

export type MonsoonIndicatorState = 'idle' | 'working' | 'unread' | 'attention' | 'error';

type IndicatorRun = Pick<CollaborationProbeItem, 'runId' | 'status' | 'phase' | 'updatedAt'>;

interface SessionIndicatorInput {
  run?: IndicatorRun | null;
  lastReadAt?: string;
  sessionUpdatedAt?: string;
  unreadCount?: number;
  localRunning?: boolean;
  localRunId?: string;
  /** Run of the current unanswered ask after the composer verifies that it can accept a reply. */
  waitingAskRunId?: string;
  modelUnavailable?: boolean;
}

export function sessionIndicatorState({
  run, lastReadAt, sessionUpdatedAt, unreadCount = 0, localRunning, localRunId, waitingAskRunId, modelUnavailable,
}: SessionIndicatorInput): MonsoonIndicatorState {
  if (modelUnavailable) return 'error';
  // A new local stream may start before the next probe replaces the preceding run.
  if ((localRunning || localRunId) && (!localRunId || localRunId !== run?.runId)) {
    return localRunId && localRunId === waitingAskRunId ? 'attention' : 'working';
  }
  if (!run) {
    if (waitingAskRunId) return 'attention';
    return unreadCount > 0 ? 'unread' : 'idle';
  }
  const verifiedAsk = !!waitingAskRunId && waitingAskRunId === run.runId;
  switch (run.status) {
    case 'queued':
    case 'running':
      return verifiedAsk ? 'attention' : 'working';
    case 'waiting':
      return run.phase === 'delegation-waiting' && !verifiedAsk ? 'working' : 'attention';
    case 'failed':
    case 'crashed':
      return 'error';
    case 'completed': {
      // Older sessions may lack timestamps. Preserve their existing read semantics.
      const completed = Date.parse(run.updatedAt ?? '');
      const read = Date.parse(lastReadAt ?? '');
      if (!Number.isFinite(completed) || !Number.isFinite(read)) return unreadCount > 0 ? 'unread' : 'idle';
      // External replies update the transcript without creating a new Monsoon run.
      const newerReply = unreadCount > 0 && Date.parse(sessionUpdatedAt ?? '') > read;
      return completed > read || newerReply ? 'unread' : 'idle';
    }
    case 'aborted':
    case 'idle':
      return 'idle';
  }
}

interface AgentIndicatorInput {
  states: Iterable<MonsoonIndicatorState>;
  busy?: boolean;
  modelUnavailable?: boolean;
}

export function agentIndicatorState({ states, busy, modelUnavailable }: AgentIndicatorInput): MonsoonIndicatorState {
  if (modelUnavailable) return 'error';
  const sessions = new Set(states);
  if (sessions.has('attention')) return 'attention';
  if (busy || sessions.has('working')) return 'working';
  if (sessions.has('error')) return 'error';
  if (sessions.has('unread')) return 'unread';
  return 'idle';
}
