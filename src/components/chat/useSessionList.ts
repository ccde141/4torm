import { readSessionModel, writeSessionModel, forgetSessionModel } from './session-model-choice';
import { useState, useCallback, useEffect, useRef } from 'react';
import {
  getSessionsByAgent,
  getSession,
  getSessionSnapshot,
  cacheSessionSnapshot,
  saveSession,
  deleteSession,
  buildSession,
  getCachedMessages,
  markSessionRead,
  changeSessionOrganization,
  previewSessionInput,
  saveSessionCollaborationMode,
} from '../../store/chat';
import type { Agent, ChatMessage } from '../../types';
import type { ChatSession, SessionReadReceipt } from '../../store/chat';
import { createLatestRequestGuard } from '../../lib/latest-request';
import { ensureSessionListRefresher, mergeSessionCollaborationMode, mergeSessionOrganization, mergeSessionRead, mergeSessionSummary, projectSessionUsage,
  sessionMessageRevision, sessionUsageKey,
  type SessionUsageDisplay } from './session-list-state';
import { useLocale } from '../../i18n/LocaleContext';
import { useMonsoonCompaction } from './useMonsoonCompaction';
import { applyModelRequest, type CurrentInputEstimate } from '../../lib/model-usage';
import type { MonsoonBrowserEvent } from '../../engine/chat/sse-events';
import { DEFAULT_MONSOON_COLLABORATION_MODE, type MonsoonCollaborationMode } from '../../../server/src/shared/monsoon-collaboration.js';

type CollaborationFeedback = { status: 'saving' } | { status: 'failed'; detail: string };
export type SessionListRead = 'ready' | 'pending' | { error: string };

/** 流注册表钩子（来自 useStreamRunners）：让切会话/删会话与后台流协同。 */
interface StreamHooks {
  background: (sessionId: string) => void;
  reconnect: (sessionId: string) => boolean;
  kill: (sessionId: string) => void;
  isRunning?: (sessionId: string) => boolean;
  isCurrentRun?: (sessionId: string, runId: string) => boolean;
  onCompaction?: (sessionId: string, event: MonsoonBrowserEvent) => void;
}

export function useSessionList(
  selectedAgent: Agent | null,
  selectedModel: string,
  setSelectedAgent: (a: Agent | null) => void,
  setMessages: (msgs: ChatMessage[]) => void,
  setStreaming: (v: boolean) => void,
  setSelectedModel: (m: string) => void,
  streamHooks?: StreamHooks,
  onSessionRead?: (agentId: string, sessionId: string, receipt: SessionReadReceipt) => void,
  readBoundary?: (sessionId: string) => string | undefined,
) {
  const { t: translate } = useLocale();
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [listRead, setListRead] = useState<SessionListRead>('ready');
  const [displayUsage, setDisplayUsage] = useState<SessionUsageDisplay>({});
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [hydratedSessionId, setHydratedSessionId] = useState<string | null>(null);
  const [lastVisit, setLastVisit] = useState<{ id: string; previousOpenedAt?: string }>();
  const [branchHistory, setBranchHistory] = useState<Pick<ChatSession, 'id' | 'agentId' | 'inheritedDelegations'>>();
  const [editingTitle, setEditingTitle] = useState(false);
  const [editTitleValue, setEditTitleValue] = useState('');
  const [collaborationFeedback, setCollaborationFeedback] = useState<Record<string, CollaborationFeedback | undefined>>({});
  const titleInputRef = useRef<HTMLInputElement>(null);
  const sessionRequestGuard = useRef(createLatestRequestGuard());
  const captureSelection = useCallback(() => sessionRequestGuard.current.capture(), []);
  const modelChoiceVersion = useRef(0);
  const visibleAgentIdRef = useRef<string | null>(selectedAgent?.id ?? null);
  const listRefresher = useRef<((agentId: string) => Promise<void>) | null>(null);
  const collaborationWrites = useRef(new Set<string>());
  const messageVersions = useRef(new Map<string, number>());
  const [creatingSession, setCreatingSession] = useState(false);
  const creatingSessionRef = useRef(false);
  // HMR may retain the old sequence ref in this slot without rerunning the id-based effect.
  visibleAgentIdRef.current = selectedAgent?.id ?? null;
  const isRunning = streamHooks?.isRunning;
  const isCurrentRun = streamHooks?.isCurrentRun;
  const activePreview = sessions.find(session => session.id === activeSessionId && session.agentId === selectedAgent?.id);
  const activeCollaborationKey = selectedAgent && activeSessionId
    ? sessionUsageKey({ agentId: selectedAgent.id, id: activeSessionId }) : undefined;
  const modeFeedback = activeCollaborationKey ? collaborationFeedback[activeCollaborationKey] : undefined;
  const isCollaborationSaving = () => !!activeCollaborationKey && collaborationWrites.current.has(activeCollaborationKey);

  const recordOpening = useCallback(async (agentId: string, id: string, current: () => boolean) => {
    try {
      const receipt = await changeSessionOrganization(agentId, id);
      setSessions(rows => rows.map(row => mergeSessionOrganization(row, receipt)));
      if (current()) setLastVisit({ id, previousOpenedAt: receipt.previousOpenedAt });
    } catch (error) {
      console.warn('[chat] 保存上次打开时间失败', error);
    }
  }, []);

  useEffect(() => {
    const agentId = selectedAgent?.id;
    if (!agentId || !activeSessionId || !selectedModel) return;
    const collaborationRevision = activePreview?.collaborationRevision ?? 0;
    if (activePreview?.currentInput?.active && activePreview.currentInput.model === selectedModel
      && isRunning?.(activeSessionId)) return;
    if (activePreview?.currentInput?.model === selectedModel
      && activePreview.currentInput.contextRevision === activePreview.messageRevision) return;
    let current = true;
    void previewSessionInput(agentId, activeSessionId, selectedModel).then(estimate => {
      if (!current || !estimate) return;
      setSessions(previous => previous.map(session => session.id === activeSessionId && session.agentId === agentId
        && (session.collaborationRevision ?? 0) === collaborationRevision
        && (estimate.contextRevision === undefined || estimate.contextRevision === session.messageRevision)
        ? mergeSessionSummary(session, { ...session, currentInput: estimate }, isRunning?.(session.id) ?? false) : session));
    }).catch(error => console.warn('[chat] 当前上下文预估失败', error));
    return () => { current = false; };
  }, [activeSessionId, selectedModel, selectedAgent?.id, activePreview?.messageRevision, activePreview?.collaborationRevision,
    activePreview?.currentInput?.active, activePreview?.currentInput?.model, activePreview?.currentInput?.contextRevision, isRunning]);

  useEffect(() => {
    visibleAgentIdRef.current = selectedAgent?.id ?? null;
  }, [selectedAgent?.id]);

  const applySessionSnapshot = useCallback((session: ChatSession, visible: boolean): boolean => {
    if (!observeMessageVersion(messageVersions.current, session)) return false;
    cacheSessionSnapshot(session);
    const running = isRunning?.(session.id) ?? false;
    setDisplayUsage(previous => projectSessionUsage(previous, [session], () => running));
    setSessions(previous => previous.map(row => sessionUsageKey(row) === sessionUsageKey(session)
      ? mergeSessionSummary(row, session, running) : row));
    if (visible && !running) setMessages(session.messages);
    return true;
  }, [isRunning, setMessages]);

  const observeCurrentInput = useCallback((sessionId: string, estimate: CurrentInputEstimate): void => {
    if (!estimate.active || !estimate.runId || !(isCurrentRun?.(sessionId, estimate.runId) ?? isRunning?.(sessionId))) return;
    setSessions(previous => previous.map(session => session.id === sessionId
      ? mergeSessionSummary(session, { ...session, currentInput: estimate }, true) : session));
  }, [isCurrentRun, isRunning]);

  const refreshSessions = useCallback((agent: Agent) => ensureSessionListRefresher(
    listRefresher, getSessionsByAgent, () => visibleAgentIdRef.current, fresh => {
      setListRead('ready');
      const current = fresh.filter(session => observeMessageVersion(messageVersions.current, session));
      setSessions(previous => {
        const byId = new Map(previous.map(session => [sessionUsageKey(session), session]));
        return fresh.map(session => {
          const local = byId.get(sessionUsageKey(session));
          return local ? mergeSessionSummary(local, session, isRunning?.(session.id) ?? false) : session;
        });
      });
      setDisplayUsage(previous => projectSessionUsage(previous, current,
        id => isRunning?.(id) ?? false));
    }, error => setListRead(current => current === 'ready' ? current : { error: String(error) }))(agent.id), [isRunning]);

  const selectAgent = useCallback((agent: Agent) => {
    if (visibleAgentIdRef.current === agent.id) {
      if (typeof listRead === 'string') return;
    } else {
      sessionRequestGuard.current.cancel();
      if (activeSessionId) streamHooks?.background(activeSessionId);
      visibleAgentIdRef.current = agent.id;
      setSelectedAgent(agent);
      setSelectedModel(agent.model || '');
      setActiveSessionId(null);
      setHydratedSessionId(null);
      setStreaming(false);
      setMessages([]);
      setSessions([]);
    }
    setListRead('pending');
    void refreshSessions(agent).catch(error => console.warn('[chat] 读取会话列表失败', error));
  }, [activeSessionId, listRead, setSelectedAgent, setMessages, setStreaming, refreshSessions, streamHooks, setSelectedModel]);

  const selectSession = useCallback(async (sessionId: string, preselected?: { session: ChatSession; agent: Agent }) => {
    const owner = preselected?.agent ?? selectedAgent;
    const listed = preselected?.session ?? sessions.find(session => session.id === sessionId && session.agentId === owner?.id);
    const clickedAt = readBoundary?.(sessionId) ?? visibleReadTime(listed,
      sessionId === activeSessionId ? getCachedMessages(sessionId) : undefined);
    const acknowledge = async (agentId: string, snapshot?: ChatSession) => {
      try {
        const boundary = clickedAt ?? visibleReadTime(snapshot) ?? new Date(0).toISOString();
        const receipt = await markSessionRead(sessionId, boundary);
        if (!receipt) return;
        setSessions(previous => previous.map(row => row.id === sessionId && row.agentId === agentId
          ? mergeSessionRead(row, receipt) : row));
        onSessionRead?.(agentId, sessionId, receipt);
      } catch (error) { console.warn('[chat] 标记会话已读失败', error); }
    };
    if (sessionId === activeSessionId) {
      if (owner) await acknowledge(owner.id);
      return;
    }
    const request = sessionRequestGuard.current.begin();
    setLastVisit(listed?.lastOpenedAt ? { id: sessionId, previousOpenedAt: listed.lastOpenedAt } : undefined);
    if (owner) void recordOpening(owner.id, sessionId, request.isCurrent);
    const choiceVersion = modelChoiceVersion.current;
    // 切走：旧会话的流转入后台继续跑（不再 abort，杜绝丢数据 + 跨 origin Failed to fetch）
    if (activeSessionId) streamHooks?.background(activeSessionId);
    setSelectedModel(readSessionModel(sessionId, preselected?.session.model ?? '', preselected?.agent.model ?? ''));
    setActiveSessionId(sessionId);

    const connected = streamHooks?.reconnect(sessionId) ?? false;
    const cached = getCachedMessages(sessionId);
    setHydratedSessionId(connected || cached ? sessionId : null);
    if (!connected) {
      setStreaming(false);
      setMessages(cached ?? []);
    }
    void getSessionSnapshot(sessionId, owner?.id).then(snapshot => {
      if (!snapshot || snapshot.id !== sessionId || (owner && snapshot.agentId !== owner.id) || !request.isCurrent()) return;
      const accepted = applySessionSnapshot(snapshot, !connected);
      if (accepted) setHydratedSessionId(sessionId);
      if (snapshot.inheritedDelegations) setBranchHistory({ id: sessionId, agentId: snapshot.agentId,
        inheritedDelegations: snapshot.inheritedDelegations });
      if (accepted && modelChoiceVersion.current === choiceVersion) {
        setSelectedModel(readSessionModel(snapshot.id, snapshot.model, owner?.model || ''));
      }
      if (accepted) void acknowledge(snapshot.agentId, snapshot);
    }).catch(error => console.warn('[chat] 读取会话失败', error));
  }, [activeSessionId, applySessionSnapshot, setMessages, setSelectedModel, setStreaming, streamHooks, selectedAgent,
    onSessionRead, readBoundary, sessions, recordOpening]);

  const activateCreatedSession = useCallback((session: ChatSession) => {
    const request = sessionRequestGuard.current.begin();
    setLastVisit({ id: session.id });
    setSelectedModel(session.model);
    setActiveSessionId(session.id);
    setHydratedSessionId(session.id);
    if (session.revision) void recordOpening(session.agentId, session.id, request.isCurrent);
  }, [setSelectedModel, recordOpening]);

  const renameSession = useCallback(async () => {
    if (!activeSessionId) return;
    const name = editTitleValue.trim();
    if (!name) { setEditingTitle(false); return; }
    const session = await getSession(activeSessionId);
    if (!session) return;
    if (session.title !== name) {
      const saved = await saveSession({ ...session, title: name, titleManual: true }, { rename: true });
      setSessions(rows => rows.map(row => sessionUsageKey(row) === sessionUsageKey(saved)
        ? mergeSessionSummary(row, saved, isRunning?.(row.id) ?? false) : row));
    }
    setEditingTitle(false);
  }, [activeSessionId, editTitleValue, isRunning]);

  const startRename = useCallback(() => {
    const s = sessions.find(s => s.id === activeSessionId);
    setEditTitleValue(s?.title || '');
    setEditingTitle(true);
    setTimeout(() => titleInputRef.current?.focus(), 0);
  }, [sessions, activeSessionId]);

  const newSession = useCallback(async () => {
    const agent = selectedAgent;
    if (!agent || creatingSessionRef.current) return;
    creatingSessionRef.current = true;
    setCreatingSession(true);
    const selection = captureSelection();
    try {
      const candidate = buildSession(agent);
      let created: ChatSession;
      try { created = await saveSession(candidate); }
      catch (error) {
        const saved = await getSessionSnapshot(candidate.id, agent.id, AbortSignal.timeout(5_000)).catch(() => null);
        if (!saved || saved.id !== candidate.id || saved.agentId !== agent.id) throw error;
        created = saved;
      }
      if (visibleAgentIdRef.current === agent.id) {
        setSessions(rows => rows.some(row => row.id === created.id) ? rows : [created, ...rows]);
        if (selection.isCurrent()) {
          if (activeSessionId) streamHooks?.background(activeSessionId);
          activateCreatedSession(created);
          setStreaming(false);
          setMessages(created.messages);
        }
      }
      void refreshSessions(agent).catch(error => console.warn('[chat] 刷新会话列表失败', error));
    } catch (e) {
      console.error('[chat] 新会话保存失败', e);
      alert(translate('chat.session.saveFailed', { detail: (e as Error).message }));
    } finally {
      creatingSessionRef.current = false;
      setCreatingSession(false);
    }
  }, [selectedAgent, activeSessionId, captureSelection, setMessages, setStreaming, streamHooks,
    translate, activateCreatedSession, refreshSessions]);

  const deleteSessionFn = useCallback((sessionId: string) => {
    // 流式中删会话：先掐流并标记弃用，阻止后台流 finalize 时重建文件（僵尸复活）
    streamHooks?.kill(sessionId);
    // 先同步从列表移除 + 清空当前会话视图，UI 立即响应。
    setSessions(prev => prev.filter(p => p.id !== sessionId));
    if (activeSessionId === sessionId) {
      sessionRequestGuard.current.cancel();
      setActiveSessionId(null);
      setMessages([]);
    }
    // 后台删除文件，不阻塞 UI；失败时刷新列表并告警，避免"删了又诈尸"还没解释
    return deleteSession(sessionId).then(() => {
      forgetSessionModel(sessionId);
      return true;
    }).catch((e) => {
      console.error('[chat] 会话删除失败', e);
      if (selectedAgent) refreshSessions(selectedAgent);
      alert(translate('chat.session.deleteFailed', { detail: (e as Error).message }));
      return false;
    });
  }, [activeSessionId, setMessages, streamHooks, selectedAgent, refreshSessions, translate]);

  const compaction = useMonsoonCompaction({ agentId: selectedAgent?.id, sessionId: activeSessionId,
    agentModel: selectedAgent?.model ?? '', progress: (sessionId, event) => {
      streamHooks?.onCompaction?.(sessionId, event);
      if (event.type === 'model-request' && event.request) setSessions(current => current.map(session =>
        session.id === sessionId ? { ...session, modelUsage: applyModelRequest(session.modelUsage, event.request!) } : session));
    },
    apply: applySessionSnapshot });

  const chooseModel = (model: string) => {
    modelChoiceVersion.current++;
    setSelectedModel(model);
    if (activeSessionId) writeSessionModel(activeSessionId, model);
  };

  const chooseCollaborationMode = async (mode: MonsoonCollaborationMode) => {
    const session = activePreview;
    const agent = selectedAgent;
    const key = activeCollaborationKey;
    if (!session || !agent || !key || isCollaborationSaving() || compaction.compacting
      || isRunning?.(session.id) || mode === (session.collaborationMode ?? DEFAULT_MONSOON_COLLABORATION_MODE)) return;
    collaborationWrites.current.add(key);
    setCollaborationFeedback(previous => ({ ...previous, [key]: { status: 'saving' } }));
    let failure: CollaborationFeedback | undefined;
    try {
      const saved = await saveSessionCollaborationMode(agent.id, session.id, mode);
      setSessions(previous => previous.map(current => mergeSessionCollaborationMode(current, saved)));
    } catch (error) {
      failure = { status: 'failed', detail: error instanceof Error ? error.message : String(error) };
      void refreshSessions(agent).catch(refreshError => console.warn('[chat] 刷新会话列表失败', refreshError));
    } finally {
      collaborationWrites.current.delete(key);
      setCollaborationFeedback(previous => {
        const next = { ...previous };
        if (failure) next[key] = failure;
        else delete next[key];
        return next;
      });
    }
  };

  return {
    chooseModel,
    chooseCollaborationMode, isCollaborationSaving,
    collaborationMode: activePreview?.collaborationMode ?? DEFAULT_MONSOON_COLLABORATION_MODE,
    collaborationModeReady: !!activePreview,
    collaborationSaving: modeFeedback?.status === 'saving',
    collaborationSaveError: modeFeedback?.status === 'failed' ? modeFeedback.detail : undefined,
    sessions, setSessions, listRead, displayUsage, activeSessionId, hydratedSessionId,
    lastVisit: lastVisit?.id === activeSessionId ? lastVisit : undefined,
    inheritedDelegations: branchHistory && branchHistory.id === activeSessionId && branchHistory.agentId === selectedAgent?.id
      ? branchHistory.inheritedDelegations : undefined,
    editingTitle, setEditingTitle, editTitleValue, setEditTitleValue, titleInputRef,
    refreshSessions, observeCurrentInput, captureSelection, applySessionSnapshot,
    selectAgent, selectSession,
    renameSession, startRename,
    newSession, creatingSession, deleteSession: deleteSessionFn,
    ...compaction,
    activateCreatedSession,
  };
}

function observeMessageVersion(versions: Map<string, number>, session: ChatSession): boolean {
  const key = sessionUsageKey(session);
  const revision = sessionMessageRevision(session);
  if (revision < (versions.get(key) ?? 0)) return false;
  versions.set(key, revision);
  return true;
}

/** Content changes stamp updatedAt on the server. An untouched session has only its original empty/history boundary. */
function visibleReadTime(session?: ChatSession, cachedMessages?: ChatMessage[]): string | undefined {
  if (session && session.updatedAt !== session.createdAt && Number.isFinite(Date.parse(session.updatedAt))) return session.updatedAt;
  const lastReply = (cachedMessages ?? session?.messages)?.findLast(message => message.role === 'assistant');
  return lastReply?.timestamp ?? session?.lastReadAt;
}
