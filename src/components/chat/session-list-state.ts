import type { TokenUsage } from '../../store/chat-token';
import type { ChatSession, SessionCollaborationMetadata } from '../../store/chat';
import { mergeModelUsage, type CurrentInputEstimate } from '../../lib/model-usage';

export type SessionUsageDisplay = Readonly<Record<string, TokenUsage | undefined>>;

export function sessionUsageKey(session: { agentId: string; id: string }): string {
  return `${session.agentId}/${session.id}`;
}

export function mergeSessionCollaborationMode(session: ChatSession, incoming: SessionCollaborationMetadata): ChatSession {
  if (session.id !== incoming.id || session.agentId !== incoming.agentId
    || (incoming.collaborationRevision ?? 0) <= (session.collaborationRevision ?? 0)) return session;
  return { ...session, collaborationMode: incoming.collaborationMode, collaborationRevision: incoming.collaborationRevision,
    settingsUpdatedAt: latestSettingsUpdate(session, incoming),
    currentInput: undefined };
}

export function sessionMessageRevision(session: Pick<ChatSession, 'messageRevision' | 'revision'>): number {
  return session.messageRevision ?? session.revision ?? 0;
}

/** A read receipt advances independently of the transcript revision. */
export function mergeSessionRead(session: ChatSession, other: Pick<ChatSession, 'lastReadAt' | 'unreadCount'>): ChatSession {
  if (!other.lastReadAt || !(Date.parse(other.lastReadAt) > (Date.parse(session.lastReadAt ?? '') || 0))) return session;
  return { ...session, lastReadAt: other.lastReadAt, unreadCount: other.unreadCount };
}

export function mergeSessionOrganization(session: ChatSession,
  other: Pick<ChatSession, 'id' | 'agentId' | 'tier' | 'lastOpenedAt' | 'organizationRevision' | 'settingsUpdatedAt'>): ChatSession {
  if (session.id !== other.id || session.agentId !== other.agentId
    || (other.organizationRevision ?? 0) <= (session.organizationRevision ?? 0)) return session;
  return { ...session, tier: other.tier, lastOpenedAt: other.lastOpenedAt, organizationRevision: other.organizationRevision,
    settingsUpdatedAt: latestSettingsUpdate(session, other) };
}

function latestSettingsUpdate(left: Pick<ChatSession, 'settingsUpdatedAt'>, right: Pick<ChatSession, 'settingsUpdatedAt'>) {
  if (!left.settingsUpdatedAt) return right.settingsUpdatedAt;
  return right.settingsUpdatedAt && Date.parse(right.settingsUpdatedAt) > Date.parse(left.settingsUpdatedAt)
    ? right.settingsUpdatedAt : left.settingsUpdatedAt;
}

/** Detail, list and live streams deliver independent facts for the same session. */
export function mergeSessionSummary(current: ChatSession, incoming: ChatSession, running: boolean): ChatSession {
  const version = sessionMessageRevision(current);
  const incomingVersion = sessionMessageRevision(incoming);
  const updated = incomingVersion > version || incomingVersion === version
    && (incoming.revision ?? 0) >= (current.revision ?? 0);
  const primary = updated ? incoming : current;
  const secondary = updated ? current : incoming;
  const summary = mergeSessionRead(mergeSessionCollaborationMode(primary, secondary), secondary);
  return { ...mergeSessionOrganization(summary, secondary),
    inheritedDelegations: undefined,
    messages: [], currentInput: latestInputEstimate(summary, [current, incoming], running),
    modelUsage: mergeModelUsage(secondary.modelUsage, primary.modelUsage) };
}

function latestInputEstimate(summary: ChatSession, sources: ChatSession[], running: boolean): CurrentInputEstimate | undefined {
  let latest: CurrentInputEstimate | undefined;
  for (const source of sources) {
    const estimate = source.currentInput;
    if (!estimate || (source.collaborationRevision ?? 0) !== (summary.collaborationRevision ?? 0)) continue;
    if (estimate.active ? !running : sessionMessageRevision(source) !== sessionMessageRevision(summary)) continue;
    if (!latest || newerEstimate(estimate, latest)) latest = estimate;
  }
  return latest;
}

function newerEstimate(candidate: CurrentInputEstimate, current: CurrentInputEstimate): boolean {
  if (!!candidate.active !== !!current.active) return candidate.active === true;
  if (candidate.active && candidate.runId && candidate.runId === current.runId) {
    const next = liveContextRevision(candidate), prior = liveContextRevision(current);
    if (next !== undefined && prior !== undefined && prior !== next) return next > prior;
  }
  return candidate.estimatedAt >= current.estimatedAt;
}

function liveContextRevision(estimate: CurrentInputEstimate): number | undefined {
  const prefix = `${estimate.runId}:`;
  const revision = estimate.contextRevision;
  if (typeof revision !== 'string' || !revision.startsWith(prefix)) return;
  const index = Number(revision.slice(prefix.length));
  return Number.isSafeInteger(index) && index >= 0 ? index : undefined;
}

/** 展示值独立于会话事实：空计量不抹掉已知值，每次有效计量即时展示。 */
export function projectSessionUsage(
  previous: SessionUsageDisplay,
  sessions: Array<{ agentId: string; id: string; tokenUsage?: TokenUsage }>,
  _busy: (sessionId: string) => boolean,
): SessionUsageDisplay {
  const next = { ...previous };
  for (const session of sessions) {
    const key = sessionUsageKey(session);
    if (session.tokenUsage) next[key] = session.tokenUsage;
  }
  return next;
}

/** 只有请求所属 Agent 仍是当前可见 Agent 时，异步结果才允许覆盖左栏。 */
export function shouldApplySessionRefresh(
  requestedAgentId: string,
  visibleAgentId: string | null,
): boolean {
  return requestedAgentId === visibleAgentId;
}

export function createSessionListRefresher<T>(
  load: (agentId: string) => Promise<T[]>,
  visibleAgentId: () => string | null,
  apply: (sessions: T[]) => void,
  onCurrentError?: (error: unknown) => void,
): (agentId: string) => Promise<void> {
  let sequence = 0;
  return async agentId => {
    if (!shouldApplySessionRefresh(agentId, visibleAgentId())) return;
    const request = ++sequence;
    const current = () => request === sequence && shouldApplySessionRefresh(agentId, visibleAgentId());
    const sessions = await load(agentId).catch(error => {
      if (current()) onCurrentError?.(error);
      throw error;
    });
    if (current()) apply(sessions);
  };
}

export function ensureSessionListRefresher<T>(
  ref: { current: ((agentId: string) => Promise<void>) | null },
  load: (agentId: string) => Promise<T[]>,
  visibleAgentId: () => string | null,
  apply: (sessions: T[]) => void,
  onCurrentError?: (error: unknown) => void,
): (agentId: string) => Promise<void> {
  if (typeof ref.current !== 'function') {
    ref.current = createSessionListRefresher(load, visibleAgentId, apply, onCurrentError);
  }
  return ref.current;
}
