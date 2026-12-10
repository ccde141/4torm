import { Fragment, useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { MAX_MESSAGE_IMAGES } from '../../engine/chat/image-attachments';
import { decidePendingAskInputRoute } from '../../engine/chat/pending-ask';
import { useLocale } from '../../i18n/LocaleContext';
import type { Agent, ChatMessage, TeamActivity, ToolStep } from '../../types';
import type { CompactionActivity } from '../common/compaction-activity';
import type { CollaborationActivity } from './collaboration-timeline';
import HumanInputList from './HumanInputList';
import { HumanMemoryGroup } from './MemoryRecallPreview';
import MessageItem from './MessageItem';
import { MonsoonCollaborationActivity } from './MonsoonCollaborationActivity';
import type { ExternalAssignmentFocus } from './MonsoonExternalAssignments';
import { MonsoonTeamActivity } from './MonsoonTeamActivity';
import PendingHumanInput, { HumanInputRecovery } from './PendingHumanInput';
import { pendingUserRecovery, unrepresentedHumanInputs, type HumanInputActivity } from './human-input-presentation';
import { projectMonsoonTranscript } from './monsoon-transcript';
import type { TeamDispatchSelection } from './team/types';
import type { AskReplyFeedback } from './useAskReplyFeedback';
import type { useHumanInput } from './useHumanInput';
import type { useMessageEditor } from './useMessageEditor';
import type { useMonsoonImages } from './useMonsoonImages';
import type { useMonsoonScroll } from './useMonsoonScroll';
import './memory-recall-preview.css';

const HISTORY_BATCH = 24;

export interface MonsoonTranscriptProps {
  sessionId: string;
  taskboardOpen: boolean;
  agent: Agent | null;
  messages: ChatMessage[];
  collaborationActivity: readonly CollaborationActivity[];
  teamDispatches: ReadonlyMap<string, TeamDispatchSelection>;
  onOpenTeamDispatch(selection: TeamDispatchSelection): void;
  onOpenExternalAssignment(selection: ExternalAssignmentFocus): void;
  askFeedback: AskReplyFeedback | null;
  onAskCheck(): void;
  streaming: boolean;
  compacting: boolean;
  compaction?: CompactionActivity;
  editor: ReturnType<typeof useMessageEditor>;
  human: ReturnType<typeof useHumanInput>;
  images: ReturnType<typeof useMonsoonImages>;
  scroll: ReturnType<typeof useMonsoonScroll>;
  answer(messageId: string, answer: string): void;
}

export function MonsoonTranscript(props: MonsoonTranscriptProps) {
  const { t, locale } = useLocale();
  const { sessionId, editor, messages, scroll, streaming, compacting, human } = props;
  const [historyState, setHistoryState] = useState({ sessionId, limit: HISTORY_BATCH });
  const historyAnchor = useRef<{ sessionId: string; height: number; top: number } | null>(null);
  const limit = historyState.sessionId === sessionId ? historyState.limit : HISTORY_BATCH;
  const transcript = useMemo(() =>
    projectMonsoonTranscript(messages, props.collaborationActivity, streaming, limit, editor.editingMsgId),
  [messages, props.collaborationActivity, streaming, limit, editor.editingMsgId]);
  const { latestAsk, memories } = transcript;
  const { teamDispatches, onOpenTeamDispatch, onOpenExternalAssignment } = props;

  const visibleDispatchKey = transcript.rows.flatMap(row =>
    row.kind === 'message' && row.message.role === 'assistant' && !row.message.toolCall && !row.message.ask
      && editor.editingMsgId !== row.message.id
      ? (row.message.activitySequence ?? []).flatMap(item =>
        item.kind === 'team' && item.event.stage === 'dispatched' ? [item.event.id] : [])
      : []).join('\n');
  const visibleDispatches = useMemo(
    () => new Set(visibleDispatchKey ? visibleDispatchKey.split('\n') : []),
    [visibleDispatchKey],
  );
  const renderTeamActivity = useCallback((event: TeamActivity) => {
    const record = event.runId ? teamDispatches.get(event.runId) : undefined;
    const linked = record?.dispatch.memberId === event.memberId ? record : undefined;
    if (linked && event.id !== linked.dispatch.id && visibleDispatches.has(linked.dispatch.id)) return null;
    return <MonsoonTeamActivity event={event} activities={linked?.events}
      onOpen={() => onOpenTeamDispatch(linked ?? { dispatch: event, events: [event] })} />;
  }, [teamDispatches, onOpenTeamDispatch, visibleDispatches]);

  const pending = useMemo(() => unrepresentedHumanInputs(messages, human.pending), [messages, human.pending]);
  const last = messages.at(-1);
  const inputRun = streaming ? messages.findLast(message => message.role === 'assistant' && message.inputRunId) : undefined;
  const inputActivity: HumanInputActivity | undefined = inputRun?.inputRunId ? {
    runId: inputRun.inputRunId, phase: inputRun.streamingPhase, ready: inputRun.inputReady === true,
    closed: inputRun.inputClosed, compacting: props.compaction?.phase === 'running',
  } : undefined;

  useLayoutEffect(() => {
    const anchor = historyAnchor.current;
    const container = scroll.containerRef.current;
    if (anchor?.sessionId === sessionId && container) container.scrollTop = anchor.top + container.scrollHeight - anchor.height;
    historyAnchor.current = null;
  });

  const deleteInput = useCallback((id: string) => {
    if (streaming || compacting || human.isWorking(id)) return;
    void editor.deleteMessage(id).then(deleted => { if (deleted) human.discard(id); });
  }, [streaming, compacting, human, editor]);

  const inputProps = {
    pending: human.pending,
    isWorking: human.isWorking,
    onCheck: (entry: (typeof human.pending)[number]) => { void human.check(entry); },
    activity: inputActivity,
    memories,
    onDelete: streaming || compacting ? undefined : deleteInput,
  };
  const liveRef = useRef({ transcript, inputProps, onOpenExternalAssignment });
  liveRef.current = { transcript, inputProps, onOpenExternalAssignment };

  const collaborationRenderers = useMemo(() => {
    void props.collaborationActivity;
    const cache = new Map<string, (step: ToolStep, index: number) => ReactNode>();
    return (messageId: string) => {
      let fn = cache.get(messageId);
      if (!fn) {
        fn = (step: ToolStep, index: number) => {
          const current = liveRef.current;
          const row = current.transcript.rows.find(item => item.kind === 'message' && item.message.id === messageId);
          const dispatch = row?.kind === 'message' ? row.dispatches?.get(index) : undefined;
          if (!dispatch) return null;
          const latest = current.transcript.collaborationRecords.get(dispatch.activity.collaborationId)
            ?.reduce((acc, event) => event.sequence > acc.sequence ? event : acc, dispatch.activity);
          return <MonsoonCollaborationActivity activity={dispatch.activity} objective={dispatch.objective}
            status={latest?.stage} onOpen={() => current.onOpenExternalAssignment({
              id: dispatch.activity.collaborationId, objective: dispatch.objective, tool: step,
            })} />;
        };
        cache.set(messageId, fn);
      }
      return fn;
    };
  }, [props.collaborationActivity]);

  const humanInputRenderers = useMemo(() => {
    void human.pending; void inputActivity?.runId; void inputActivity?.phase;
    void inputActivity?.ready; void inputActivity?.closed; void inputActivity?.compacting;
    void streaming; void compacting;
    const cache = new Map<string, (inputId: string) => ReactNode>();
    return (message: ChatMessage) => {
      let fn = cache.get(message.id);
      if (!fn) {
        fn = (id: string) => <HumanInputList message={message} inputId={id} {...liveRef.current.inputProps} />;
        cache.set(message.id, fn);
      }
      return fn;
    };
  }, [human.pending, inputActivity?.runId, inputActivity?.phase, inputActivity?.ready, inputActivity?.closed,
    inputActivity?.compacting, streaming, compacting]);

  const canReattach = !!props.agent && !compacting && !streaming
    && decidePendingAskInputRoute(latestAsk, props.askFeedback, false) === 'new';

  return <div className="chat__messages monsoon-transcript" ref={scroll.containerRef}
    style={{ paddingRight: props.taskboardOpen ? 'calc(var(--space-6) + 30px)' : 'var(--space-6)' }}>
    {transcript.hiddenCount > 0 && <button type="button" className="chat__history-more ui-pill"
      style={{ alignSelf: 'center' }}
      onClick={() => {
        const container = scroll.containerRef.current;
        if (container) historyAnchor.current = { sessionId, height: container.scrollHeight, top: container.scrollTop };
        setHistoryState({ sessionId, limit: limit + HISTORY_BATCH });
      }}>{t('chat.page.loadOlder', { count: Math.min(transcript.hiddenCount, HISTORY_BATCH) })}</button>}
    {transcript.rows.map(row => {
      if (row.kind === 'collaboration') return <MonsoonCollaborationActivity key={`activity:${row.activity.id}`}
        activity={row.activity} onOpen={() => onOpenExternalAssignment({ id: row.activity.collaborationId })} />;
      const { message } = row;
      const pendingUser = pendingUserRecovery(message, human.pending, messages);
      const editing = editor.editingMsgId === message.id;
      const showInput = !!message.humanInputs?.length || !!message.inputRecoveryError;
      const reattach = canReattach ? reattachOmittedImages(props, message) : undefined;
      const feedback = props.askFeedback?.askId === message.id ? props.askFeedback : null;
      const item = <MessageItem msg={message} agent={props.agent} sessionId={sessionId}
        onReattachOmittedImages={reattach} compactionMarkers={row.compactionMarkers}
        userNotice={pendingUser ? <HumanInputRecovery pending={pendingUser}
          busy={human.isWorking(pendingUser.input.id)} english={locale === 'en-US'}
          onCheck={() => { void human.check(pendingUser); }} /> : undefined}
        askStatus={message.ask && !message.ask.answered
          ? message.id === latestAsk?.id ? feedback?.status ?? 'checking' : 'expired' : feedback?.status}
        askStatusDetail={feedback?.detail}
        onAskCheck={message.id === latestAsk?.id ? props.onAskCheck : undefined}
        isStreaming={streaming && !message.streamStopped && message === last}
        compacting={props.compaction?.phase === 'running' && message === last}
        isEditing={editing} editContent={editor.editContent} editError={editing ? editor.editError : undefined}
        setEditContent={editor.setEditContent} onSaveEdit={editor.saveEdit}
        onCancelEdit={editor.cancelEdit} onStartEdit={editor.startEdit}
        renderHumanInput={row.inlineInputs && message.humanInputs?.length ? humanInputRenderers(message) : undefined}
        renderTeamActivity={message.activitySequence?.some(entry => entry.kind === 'team') ? renderTeamActivity : undefined}
        renderCollaboration={row.dispatches ? collaborationRenderers(message.id) : undefined}
        onDeleteMessage={message.inputHistoryState ? deleteInput : editor.deleteMessage} onAskReply={props.answer} />;
      return <Fragment key={message.id}>
        {message.role === 'user'
          ? <HumanMemoryGroup sources={memories.get(message.id)} messageId={message.id}>{item}</HumanMemoryGroup> : item}
        {showInput && <HumanInputList message={message} inline={row.inlineInputs} {...inputProps} />}
      </Fragment>;
    })}
    {pending.map(entry => <PendingHumanInput key={entry.input.id} pending={entry}
      busy={human.isWorking(entry.input.id)} english={locale === 'en-US'} activity={inputActivity}
      onDelete={streaming || compacting ? undefined : () => deleteInput(entry.input.id)}
      onCheck={() => { void human.check(entry); }} />)}
    <div ref={scroll.endRef} />
  </div>;
}

function reattachOmittedImages({ agent, messages, images, sessionId }: MonsoonTranscriptProps, message: ChatMessage) {
  const omission = message.imageOmission;
  if (!agent || !omission?.sourceMessageId) return;
  const source = messages.find(item => item.id === omission.sourceMessageId && item.role === 'user');
  const attachments = source?.agentId === agent.id ? source.images : undefined;
  if (attachments?.length !== omission.included + omission.omitted) return;
  const staged = new Set(images.drafts.flatMap(draft => 'source' in draft ? [draft.id] : []));
  const available = attachments.slice(omission.included).filter(image => !staged.has(image.id));
  if (!available.length) return;
  return () => {
    images.reattach(agent.id, sessionId, available);
    if (message.contextOmitted && omission.included === 0 && images.drafts.length + available.length <= MAX_MESSAGE_IMAGES) {
      images.setRequireAllImages(true);
    }
  };
}
