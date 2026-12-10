import { useCallback, useEffect, useRef, useState } from 'react';
import { useConfirm } from '../../../components/common/ConfirmDialog';
import { getConvectionCreateError } from './convection-guards';
import { createConvectionCreateGate } from './convection-create-gate';
import { pauseConvectionRound, resumeConvectionRound, stopConvectionRound, updateConvectionTopic,
  createConvectionSession, deleteConvectionMessage, deleteConvectionSession, editConvectionMessage, joinConvectionSession, leaveConvectionSession, openConvectionWorkspace, renameConvectionSession, reorderConvectionSession, setConvectionChair } from './convection-control-client';
import { useConvectionSessionRuntime, type ConvectionPageProps } from './useConvectionSessionRuntime';
import type { ConvectionRoomSummary } from './useConvectionConferenceFeed';
import { useConvectionTurns } from './useConvectionTurns';
import { clearConvectionRoomDrafts } from './convection-composer-drafts';

export function useConvectionController(props: ConvectionPageProps) {
  const runtime = useConvectionSessionRuntime(props);
  const turns = useConvectionTurns(runtime, props.active ?? true);
  const {
    translate, agents, sessions, activeSession, activeId,
    selectedSessionId, selectionRevision, setActiveId, setMsgs, cMsgs,
    setCMsgs, destructivePending, messagesRef, refreshSessions, loadSession, setSessions,
  } = runtime;
  const { onNavigate } = props;
  const confirm = useConfirm();
  const createGate = useRef(createConvectionCreateGate());
  const [creating, setCreating] = useState(false);
  const [deletingSessionId, setDeletingSessionId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState<string | null>(null);
  const [editValue, setEditValue] = useState('');
  const [editDraft, setEditDraft] = useState<{
    sessionId: string; selection: number; messageId: string; content: string;
  } | null>(null);
  const savingMessages = useRef(new Set<string>());
  const cRef = useRef<HTMLDivElement>(null);
  const configurationWrites = useRef(new Set<string>());
  const [, updateConfigurationState] = useState(0);
  const pendingPlanControl = useRef<string | null>(null);
  const [planControlRoom, setPlanControlRoom] = useState<string | null>(null);
  const [planControlError, setPlanControlError] = useState<string | null>(null);
  const [chairOpen, setChairOpen] = useState(() => { try { return localStorage.getItem('conv.chairOpen') === '1'; } catch { return false; } });
  const toggleChair = useCallback(() => setChairOpen(o => {
    const next = !o;
    try { localStorage.setItem('conv.chairOpen', next ? '1' : '0'); } catch { /* ignore */ }
    return next;
  }), []);

  // 创建会话
  const handleNew = () => createGate.current.run(async () => {
    setCreating(true);
    try {
      const createError = getConvectionCreateError(agents.length, translate('convection.page.needAgents'));
      if (createError) {
        const goToAgents = await confirm({
          title: translate('convection.page.cannotCreate'), message: createError,
          cancelText: translate('common.cancel'),
          confirmText: translate('convection.page.manageAgents'),
        });
        if (goToAgents) onNavigate?.('agent');
        return;
      }
      const chair = agents[0];
      const participants = agents.slice(1, 3);
      const d = await createConvectionSession({
        chairAgentId: chair.id, participantAgentIds: participants.map(a => a.id),
      });
      await refreshSessions();
      await loadSession(d.id);
    } catch (e) { console.error('[convection] create failed', e); alert(`${translate('convection.page.createFailed')}: ${(e as Error).message}`); }
    finally { setCreating(false); }
  });

  async function controlAction(action: () => Promise<unknown>, fallback: string,
    shouldReport: () => boolean = () => true): Promise<boolean> {
    try {
      await action();
      return true;
    } catch (error) {
      if (shouldReport()) alert(`${fallback}: ${(error as Error).message}`);
      return false;
    }
  }

  // 重命名
  const handleRename = async (id: string, title: string) => {
    setEditingTitle(null);
    if (!title.trim()) return;
    if (await controlAction(
      () => renameConvectionSession(id, title), translate('convection.page.renameFailed'),
    )) refreshSessions();
  };

  // 删除
  const handleDelete = async (id: string) => {
    if (destructivePending.current) return;
    const session = sessions.find(item => item.id === id);
    if (!session) return;
    destructivePending.current = true; setDeletingSessionId(id);
    try {
      if (!await confirm({ title: translate('convection.page.deleteTitle', { title: session.title }),
        message: translate('convection.page.deleteMessage'), confirmText: translate('common.delete'), danger: true })) return;
      if (!(await controlAction(
        () => deleteConvectionSession(id), translate('convection.page.deleteFailed'),
      ))) return;
      clearConvectionRoomDrafts(id);
      if (selectedSessionId.current === id) { setActiveId(null); setMsgs([]); setCMsgs([]); }
      await refreshSessions();
    } finally { destructivePending.current = false; setDeletingSessionId(null); }
  };

  async function configureRoom(action: (id: string) => Promise<Partial<Pick<ConvectionRoomSummary,
    'participantAgentIds' | 'chairAgentId' | 'topic'>>>): Promise<boolean> {
    if (!activeId || configurationWrites.current.has(activeId) || runtime.activeRoundRef.current
      || pendingPlanControl.current === activeId) return false;
    configurationWrites.current.add(activeId);
    updateConfigurationState(version => version + 1);
    try {
      const result = await action(activeId);
      setSessions(rooms => rooms.map(room => room.id === activeId ? { ...room, ...result } : room));
      return true;
    } catch {
      await refreshSessions();
      return false;
    } finally {
      configurationWrites.current.delete(activeId);
      updateConfigurationState(version => version + 1);
    }
  }

  const handleJoin = (agentId: string) => configureRoom(id => joinConvectionSession(id, agentId));
  const handleLeave = (agentId: string) => configureRoom(id => leaveConvectionSession(id, agentId));
  const handleSetChair = (agentId: string) => configureRoom(id => setConvectionChair(id, agentId));
  const handleReorder = async (fromIdx: number, toIdx: number) => {
    if (!activeSession) return false;
    const arr = [...activeSession.participantAgentIds];
    const [item] = arr.splice(fromIdx, 1);
    if (!item || toIdx < 0 || toIdx > arr.length) return false;
    arr.splice(toIdx, 0, item);
    return configureRoom(id => reorderConvectionSession(id, arr));
  };

  const handleOpenWorkspace = async () => {
    if (!activeId) return;
    await controlAction(
      () => openConvectionWorkspace(activeId), translate('convection.page.workspaceFailed'),
    );
  };

  const updateTopic = (topic: string) => configureRoom(async id => {
    await updateConvectionTopic(id, topic);
    return { topic };
  });
  const configurationPending = activeId !== null && configurationWrites.current.has(activeId);
  const controlPlan = async (command: typeof pauseConvectionRound) => {
    const plan = runtime.plan;
    if (!activeId || !plan || pendingPlanControl.current || configurationWrites.current.has(activeId)) return;
    pendingPlanControl.current = activeId;
    setPlanControlRoom(activeId);
    setPlanControlError(null);
    const stopping = command === stopConvectionRound;
    const previousStopped = runtime.stoppedRef.current;
    if (stopping && runtime.busy) runtime.stoppedRef.current = true;
    try {
      await command(activeId, plan.runId);
      if (stopping && plan.state === 'paused') runtime.recordPublicRound(activeId, 'aborted');
    } catch {
      if (selectedSessionId.current === activeId) {
        if (stopping) runtime.stoppedRef.current = previousStopped;
        setPlanControlError(activeId);
      }
    }
    try {
      await runtime.readPlan(activeId);
    } catch (error) {
      console.error('[convection] plan state refresh failed', error);
    } finally {
      pendingPlanControl.current = null;
      setPlanControlRoom(null);
    }
  };
  const ownsSelection = (sessionId: string, selection: number) =>
    selectedSessionId.current === sessionId && selectionRevision.current === selection;
  const currentDraft = editDraft && activeId === editDraft.sessionId
    && ownsSelection(editDraft.sessionId, editDraft.selection) ? editDraft : null;
  const handleStartEdit = (messageId: string) => {
    if (!activeId || selectedSessionId.current !== activeId) return;
    const message = messagesRef.current.find(item => item.recordId === messageId);
    if (!message || message.streaming || message.execution?.status === 'running') return;
    setEditDraft({ sessionId: activeId, selection: selectionRevision.current, messageId, content: message.content });
  };
  const setEditMsgContent = (content: string) => setEditDraft(current =>
    current && ownsSelection(current.sessionId, current.selection) ? { ...current, content } : current);
  const handleSaveEdit = async () => {
    if (!currentDraft) return;
    const { sessionId, selection, messageId, content } = currentDraft;
    const isCurrent = () => ownsSelection(sessionId, selection);
    if (!isCurrent() || savingMessages.current.has(messageId)) return;
    savingMessages.current.add(messageId);
    try {
      const saved = await controlAction(() => editConvectionMessage(sessionId, messageId, content),
        translate('convection.page.editMessageFailed'), isCurrent);
      if (!saved || !isCurrent()) return;
      setMsgs(rows => isCurrent() ? rows.map(row => row.recordId === messageId
        ? { ...row, content, rawContent: undefined } : row) : rows);
      setEditDraft(current => current === currentDraft ? null : current);
    } finally { savingMessages.current.delete(messageId); }
  };
  const handleCancelEdit = () => setEditDraft(null);

  // 消息删除
  const handleDeleteMsg = async (messageId: string) => {
    const sessionId = activeId, selection = selectionRevision.current;
    if (!sessionId || !ownsSelection(sessionId, selection) || destructivePending.current) return;
    const isCurrent = () => ownsSelection(sessionId, selection);
    destructivePending.current = true;
    try {
      if (!await confirm({ title: translate('convection.page.deleteMessageTitle'),
        message: translate('convection.page.deleteMessageBody'), confirmText: translate('common.delete'), danger: true })) return;
      if (!isCurrent() || !messagesRef.current.some(message => message.recordId === messageId)) return;
      if (await controlAction(
        () => deleteConvectionMessage(sessionId, messageId), translate('convection.page.deleteMessageFailed'), isCurrent,
      )) {
        if (isCurrent()) setMsgs(rows => isCurrent() ? rows.filter(row => row.recordId !== messageId) : rows);
      }
    } finally { destructivePending.current = false; }
  };

  useEffect(() => {
    const el = cRef.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 150) {
      el.scrollTo(0, el.scrollHeight);
    }
  }, [cMsgs]);
  return { ...runtime, ...turns, updateTopic, configurationPending,
    planControlPending: Boolean(activeId && planControlRoom === activeId),
    planControlFailed: Boolean(activeId && planControlError === activeId),
    pausePlan: () => controlPlan(pauseConvectionRound), resumePlan: () => controlPlan(resumeConvectionRound),
    stopPlan: () => controlPlan(stopConvectionRound),
    creating, deletingSessionId, editingTitle, setEditingTitle, editValue,
    setEditValue, editingMessageId: currentDraft?.messageId ?? null,
    editMsgContent: currentDraft?.content ?? '', setEditMsgContent, cRef,
    chairOpen, toggleChair, handleNew, handleRename, handleDelete,
    handleJoin, handleLeave, handleSetChair, handleReorder, handleOpenWorkspace,
    handleStartEdit, handleSaveEdit, handleCancelEdit, handleDeleteMsg,
  };
}
