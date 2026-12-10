import { useMonsoonEntrance, useMonsoonOutgoingEntrance, useMonsoonReplyEntrance } from './useMonsoonEntrance';
import './monsoon-surfaces.css';
import './monsoon-toolbar.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getAgents } from '../../store/agent';
import { getSession } from '../../store/chat';
import type { Agent, ChatMessage } from '../../types';
import { useLocale } from '../../i18n/LocaleContext';
import { useConfirm } from '../common/ConfirmDialog';
import { useSessionList } from './useSessionList';
import { useSessionMenuActions } from './useSessionMenuActions';
import { useMessageEditor } from './useMessageEditor';
import { useStreamRunners } from './useStreamRunners';
import { useHumanInput } from './useHumanInput';
import { useMonsoonCatalog } from './useMonsoonCatalog';
import { useMonsoonIndicatorRead } from './useMonsoonIndicatorRead';
import { projectMonsoonIndicators } from './monsoon-sidebar-indicators';
import { useMonsoonTaskboard } from './useMonsoonTaskboard';
import { useMonsoonImages } from './useMonsoonImages';
import { monsoonDraftKey, useMonsoonComposerDrafts } from './useMonsoonComposerDrafts';
import { useMonsoonScroll } from './useMonsoonScroll';
import { useMonsoonCollaborationActivity } from './useMonsoonCollaborationActivity';
import { useMonsoonActions } from './useMonsoonActions';
import { useMonsoonExternalChanges } from './useMonsoonExternalChanges';
import { MonsoonSidebar } from './MonsoonSidebar';
import { MonsoonConversation } from './MonsoonConversation';
import '../../styles/components/chat.css';
import '../../styles/components/session-list.css';
import '../../styles/components/loading.css';

export interface ChatPageProps {
  active?: boolean;
  preselectSession?: string;
  onClearPreselect?: () => void;
}

export default function ChatPage({ active = true, preselectSession, onClearPreselect }: ChatPageProps) {
  const { t } = useLocale();
  const confirm = useConfirm();
  const [selectedAgent, setSelectedAgent] = useState<Agent | null>(null);
  const [messages, setMessagesState] = useState<ChatMessage[]>([]);
  const [streaming, setStreaming] = useState(false);
  const messagesRef = useRef<ChatMessage[]>([]);
  const activeSessionIdRef = useRef<string | null>(null);
  const selectedAgentIdRef = useRef<string | null>(null);
  const setMessages = useCallback((next: ChatMessage[]) => {
    messagesRef.current = next; setMessagesState(next);
  }, []);

  const catalog = useMonsoonCatalog(active, selectedAgent, setSelectedAgent);
  const { sessionsByAgent, runsBySession, onSessionRead, readBoundary } = useMonsoonIndicatorRead(active, catalog.agents);
  const inputObserver = useRef<ReturnType<typeof useSessionList>['observeCurrentInput'] | null>(null);
  const onCurrentInput = useCallback<NonNullable<typeof inputObserver.current>>((id, estimate) =>
    inputObserver.current?.(id, estimate), []);
  const runners = useStreamRunners(() => activeSessionIdRef.current, setMessages, setStreaming, onCurrentInput);
  const sessions = useSessionList(selectedAgent, catalog.selectedModel,
    setSelectedAgent, setMessages, setStreaming, catalog.setSelectedModel, runners, onSessionRead, readBoundary);
  useEffect(() => { inputObserver.current = sessions.observeCurrentInput; }, [sessions.observeCurrentInput]);
  const taskboard = useMonsoonTaskboard(sessions.activeSessionId, activeSessionIdRef, streaming);
  const composer = useMonsoonComposerDrafts(selectedAgent?.id, sessions.activeSessionId);
  const { draft: { text: input }, setInput } = composer;
  const images = useMonsoonImages(active, composer);
  const menuActions = useSessionMenuActions(active, selectedAgent, sessions, message => window.alert(message));
  const scroll = useMonsoonScroll(messages, sessions.activeSessionId, sessions.hydratedSessionId, active);
  const human = useHumanInput({ agent: selectedAgent, sessionId: sessions.activeSessionId, onSend: scroll.prepareOutgoing,
    runners, refresh: sessions.refreshSessions,
    getMessages: () => messagesRef.current,
    clearText: text => { setInput(previous => previous.trim() === text ? '' : previous); images.setError(''); },
    onTaskboard: (sessionId, board) => {
      if (activeSessionIdRef.current === sessionId) taskboard.applyAgent(board);
    },
  });
  const editor = useMessageEditor(sessions.activeSessionId, selectedAgent,
    sessions.applySessionSnapshot, sessions.captureSelection);
  const collaborationActivity = useMonsoonCollaborationActivity(active, selectedAgent?.id, sessions.activeSessionId);
  const actions = useMonsoonActions({ selectedAgent, selectedModel: catalog.selectedModel,
    activeSessionId: sessions.activeSessionId, streaming, input, messages, setMessages,
    setStreaming, messagesRef, selectedAgentIdRef, activeSessionIdRef, runners, human,
    sessions, images, composer, scroll, taskboard, translate: t });
  const { agentIndicators, sessionIndicators, visibleSessions } = useMemo(() => projectMonsoonIndicators({
    agents: catalog.agents, providerIds: catalog.providerIds, sessionsByAgent, runsBySession,
    selectedAgentId: selectedAgent?.id, visibleSessions: sessions.sessions, activeSessionId: sessions.activeSessionId,
    liveRunIds: runners.liveRunIds, activeModel: catalog.selectedModel, waitingAskRunId: actions.waitingAskRunId,
  }), [catalog.agents, catalog.providerIds, sessionsByAgent, runsBySession, selectedAgent?.id, sessions.sessions,
    sessions.activeSessionId, runners.liveRunIds, catalog.selectedModel, actions.waitingAskRunId]);
  const entranceRef = useMonsoonEntrance(active, selectedAgent?.id, sessions.activeSessionId,
    visibleSessions.length > 0, sessions.activeSessionId === sessions.hydratedSessionId);
  useMonsoonOutgoingEntrance(scroll.containerRef, scroll.outgoingIdRef);
  const visibleSession = active && sessions.activeSessionId === sessions.hydratedSessionId ? sessions.activeSessionId : null;
  useMonsoonReplyEntrance(scroll.containerRef, visibleSession, visibleSession ? runners.liveRunIds.get(visibleSession) : undefined);
  useMonsoonExternalChanges({ active, agent: selectedAgent,
    activeSessionId: sessions.activeSessionId, streaming, activeSessionIdRef,
    selectedAgentIdRef, messagesRef, runnersRef: runners.runners, setMessages,
    refreshSessions: sessions.refreshSessions, reportError: images.setError });

  useEffect(() => { activeSessionIdRef.current = sessions.activeSessionId; }, [sessions.activeSessionId]);
  useEffect(() => { selectedAgentIdRef.current = selectedAgent?.id ?? null; }, [selectedAgent?.id]);
  usePreselectedSession(preselectSession, onClearPreselect, catalog.agents, selectedAgent?.id,
    sessions.selectAgent, sessions.selectSession);

  const deleteSession = async (session: (typeof sessions.sessions)[number]) => {
    const accepted = await confirm({ title: t('chat.page.deleteSessionTitle', { title: session.title }),
      message: t('chat.page.deleteSessionMessage'), confirmText: t('common.delete'), danger: true });
    if (accepted && await sessions.deleteSession(session.id)) {
      composer.discard(monsoonDraftKey(session.agentId, session.id));
      actions.forgetDraftWrite(session.id);
    }
  };

  return <div ref={entranceRef} className="monsoon-workspace" style={{ display: 'flex', height: '100%', overflow: 'hidden' }}>
    <MonsoonSidebar agents={catalog.agents}
      selectedAgent={selectedAgent} sessions={visibleSessions} listRead={sessions.listRead} displayUsage={sessions.displayUsage}
      hasDraft={composer.hasDraft}
      agentIndicators={agentIndicators} sessionIndicators={sessionIndicators}
      activeSessionId={sessions.activeSessionId} isRunning={runners.isRunning} selectAgent={sessions.selectAgent}
      selectSession={sessions.selectSession} newSession={sessions.newSession} creatingSession={sessions.creatingSession}
      setSessionTier={menuActions.setSessionTier} branchSession={menuActions.branchSession} copying={menuActions.copying}
      deleteSession={session => { void deleteSession(session); }} />
    <section style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', position: 'relative' }}>
      <MonsoonConversation agent={selectedAgent} messages={messages} streaming={streaming}
        indicator={sessionIndicators.get(sessions.activeSessionId ?? '') ?? 'idle'}
        collaborationActivity={collaborationActivity.events} collaborationConnection={collaborationActivity.connection}
        collaborationModeLocked={actions.startingTurn}
        onChangeCollaborationMode={mode => {
          if (!streaming && !actions.isStartingTurn()) void sessions.chooseCollaborationMode(mode);
        }}
        askFeedback={actions.askFeedback.feedback} onAskCheck={() => { void actions.checkAsk(); }}
        compacting={actions.compacting} input={input} setInput={setInput}
        compaction={sessions.activeSessionId ? runners.compactions[sessions.activeSessionId] : undefined}
        models={catalog.models} selectedModel={catalog.selectedModel}
        setSelectedModel={sessions.chooseModel} sessions={sessions} editor={editor}
        human={human} scroll={scroll} taskboard={taskboard} images={images}
        send={command => { void actions.send(command); }} stop={actions.stop} stopError={actions.stopError}
        answer={(messageId, answer) => { void actions.answer(messageId, answer); }} />
    </section>
  </div>;
}

function usePreselectedSession(
  sessionId: string | undefined,
  clear: (() => void) | undefined,
  agents: Agent[],
  selectedAgentId: string | undefined,
  selectAgent: (agent: Agent) => void,
  selectSession: ReturnType<typeof useSessionList>['selectSession'],
) {
  useEffect(() => {
    if (!sessionId) return;
    let current = true;
    void (async () => {
      const session = await getSession(sessionId);
      if (!session || !current) return;
      const availableAgents = agents.length ? agents : await getAgents();
      const agent = availableAgents.find(candidate => candidate.id === session.agentId);
      if (!agent || !current) return;
      if (selectedAgentId !== agent.id) selectAgent(agent);
      void selectSession(session.id, { session, agent });
      clear?.();
    })();
    return () => { current = false; };
  }, [sessionId, agents, selectedAgentId, selectAgent, selectSession, clear]);
}
