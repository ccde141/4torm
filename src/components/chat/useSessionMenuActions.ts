import { useRef, useState } from 'react';
import { useLocale } from '../../i18n/LocaleContext';
import { changeSessionOrganization, copySessionBranch, type ChatSession, type SessionTier } from '../../store/chat';
import type { Agent } from '../../types';
import { mergeSessionOrganization, sessionUsageKey } from './session-list-state';
import { readSessionModelPreference, writeSessionModel } from './session-model-choice';
import type { useSessionList } from './useSessionList';

export function useSessionMenuActions(active: boolean, agent: Agent | null, sessions: ReturnType<typeof useSessionList>,
  reportError: (message: string) => void) {
  const { t } = useLocale();
  const pending = useRef(new Set<string>());
  const [copying, setCopying] = useState<ReadonlySet<string>>(() => new Set());
  const copies = useRef(new Map<string, string>());
  const viewing = useRef({ active, agentId: agent?.id, sessionId: sessions.activeSessionId });
  if (viewing.current.agentId !== agent?.id || viewing.current.sessionId !== sessions.activeSessionId || viewing.current.active !== active) {
    viewing.current = { active, agentId: agent?.id, sessionId: sessions.activeSessionId };
  }

  async function setSessionTier(session: ChatSession, tier: SessionTier) {
    if (agent?.id !== session.agentId || (session.tier ?? 'unassigned') === tier) return;
    try {
      const saved = await changeSessionOrganization(agent.id, session.id, tier);
      sessions.setSessions(rows => rows.map(row => mergeSessionOrganization(row, saved)));
    } catch (error) { reportError(t('chat.session.tierFailed', { detail: String(error) })); }
  }

  async function branchSession(session: ChatSession) {
    if (!agent || session.agentId !== agent.id) return;
    const key = sessionUsageKey(session);
    if (pending.current.has(key)) return;
    pending.current.add(key);
    setCopying(new Set(pending.current));
    const originalView = viewing.current;
    // A lost response and a manual retry must resolve to the same branch.
    try {
      const targetId = copies.current.get(key) ?? `${agent.id.length <= 116 ? agent.id + '-' : ''}branch-${crypto.randomUUID()}`;
      copies.current.set(key, targetId);
      const model = readSessionModelPreference(session.id);
      const copy = await copySessionBranch(agent.id, session.id, targetId);
      copies.current.delete(key);
      if (model && !readSessionModelPreference(copy.id)) writeSessionModel(copy.id, model);
      if (viewing.current.agentId !== agent.id) return;
      sessions.setSessions(rows => [{ ...copy, messages: [] }, ...rows.filter(row => row.id !== copy.id)]);
      if (viewing.current === originalView && originalView.active) await sessions.selectSession(copy.id, { session: copy, agent });
      void sessions.refreshSessions(agent).catch(error => console.warn('[chat] 刷新会话列表失败', error));
    } catch (error) { reportError(t('chat.session.branchFailed', { detail: String(error) })); }
    finally { pending.current.delete(key); setCopying(new Set(pending.current)); }
  }

  return { setSessionTier, branchSession, copying };
}
