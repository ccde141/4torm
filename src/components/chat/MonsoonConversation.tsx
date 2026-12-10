import { useCallback, useLayoutEffect, useMemo, useState } from 'react';
import { MonsoonCommands } from './MonsoonCommands';
import { BackdropFadeEdges } from '../layout/BackdropFadeEdges';
import { compactionUnavailable } from './monsoon-commands';
import { MonsoonComposerSettings } from './MonsoonComposerSettings';
import { MonsoonConversationHeader } from './MonsoonConversationHeader';
import { MonsoonCollaborationWorkspace, type CollaborationWorkspaceRequest } from './MonsoonCollaborationWorkspace';
import type { ExternalAssignmentFocus } from './MonsoonExternalAssignments';
import { IMAGE_ACCEPT } from '../../engine/chat/image-attachments';
import { decidePendingAskInputRoute, findLatestAnswerableAsk } from '../../engine/chat/pending-ask';
import { useLocale } from '../../i18n/LocaleContext';
import { CompactionStatus } from '../common/CompactionStatus';
import type { MonsoonCollaborationMode } from '../../../server/src/shared/monsoon-collaboration.js';
import ExecutionStatusBar from './ExecutionStatusBar';
import { ImageDrafts } from './MessageImages';
import { MonsoonTranscript, type MonsoonTranscriptProps } from './MonsoonTranscript';
import { projectTeamDispatches } from './monsoon-team-activity';
import TaskBoardDrawer, { RAIL_W } from './TaskBoardDrawer';
import type { TeamDispatchSelection } from './team/types';
import type { useSessionList } from './useSessionList';
import type { useMonsoonTaskboard } from './useMonsoonTaskboard';
import type { CollaborationConnection } from './useMonsoonCollaborationActivity';
import type { MonsoonIndicatorState } from './monsoon-indicator-state';

interface MonsoonConversationProps extends Omit<MonsoonTranscriptProps,
  'sessionId' | 'taskboardOpen' | 'teamDispatches' | 'onOpenTeamDispatch' | 'onOpenExternalAssignment'> {
  input: string;
  setInput(value: string): void;
  models: { key: string; label: string }[];
  selectedModel: string;
  setSelectedModel(value: string): void;
  sessions: ReturnType<typeof useSessionList>;
  collaborationModeLocked: boolean;
  indicator: MonsoonIndicatorState;
  collaborationConnection?: CollaborationConnection;
  onChangeCollaborationMode(mode: MonsoonCollaborationMode): void;
  taskboard: ReturnType<typeof useMonsoonTaskboard>;
  send(command?: '/compact'): void;
  stop(): void;
  stopError?: string;
}

export function MonsoonConversation(props: MonsoonConversationProps) {
  const { t } = useLocale();
  const sessionId = props.sessions.activeSessionId;
  const owner = props.agent && sessionId ? `${props.agent.id}/${sessionId}` : null;
  const [collaboration, setCollaboration] = useState<{ owner: string; request: CollaborationWorkspaceRequest } | null>(null);
  if (collaboration && collaboration.owner !== owner) setCollaboration(null);
  const teamDispatches = useMemo(() => projectTeamDispatches(props.messages), [props.messages]);
  const currentSession = props.sessions.sessions.find(session => session.id === sessionId);
  const inherited = props.sessions.inheritedDelegations;
  const activity = useMemo(() => inherited?.length
    ? [...inherited.flatMap(record => record.activity), ...props.collaborationActivity]
      .sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.sequence - b.sequence)
    : props.collaborationActivity, [inherited, props.collaborationActivity]);
  const openCollaboration = useCallback((request: CollaborationWorkspaceRequest) => {
    if (owner) setCollaboration({ owner, request });
  }, [owner]);
  const openTeamDispatch = useCallback((focus: TeamDispatchSelection) =>
    openCollaboration({ channel: 'team', focus }), [openCollaboration]);
  const openExternalAssignment = useCallback((focus: ExternalAssignmentFocus) =>
    openCollaboration({ channel: 'external', focus }), [openCollaboration]);
  if (!sessionId) return <div className="monsoon-conversation-empty" style={emptyStyle}>
    <EmptyIcon /><span style={{ fontSize: 'var(--text-sm)' }}>
      {props.agent ? t('chat.page.selectSession') : t('chat.page.chooseAgent')}
    </span>
  </div>;
  const sessionTitle = currentSession?.title;
  return <>
    <MonsoonConversationHeader agent={props.agent} sessionId={sessionId} sessions={props.sessions} indicator={props.indicator}
      onOpenCollaboration={() => openCollaboration({})} />
    <main className="monsoon-reading-viewport" style={{ position: 'relative', flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column',
      marginRight: props.taskboard.open ? 0 : RAIL_W }}>
      <MonsoonTranscript sessionId={sessionId} agent={props.agent} messages={props.messages}
        teamDispatches={teamDispatches} onOpenTeamDispatch={openTeamDispatch}
        onOpenExternalAssignment={openExternalAssignment}
        collaborationActivity={activity} askFeedback={props.askFeedback}
        onAskCheck={props.onAskCheck} streaming={props.streaming} compacting={props.compacting}
        compaction={props.compaction} editor={props.editor} human={props.human} images={props.images}
        scroll={props.scroll} taskboardOpen={props.taskboard.open} answer={props.answer} />
      <BackdropFadeEdges />
      {props.scroll.showJump && <button className="chat__jump-bottom"
        onClick={() => props.scroll.scrollToBottom('smooth')} aria-label={t('chat.page.jumpBottom')}
        title={t('chat.page.jumpLatest')}>↓</button>}
    </main>
    <Composer key={`${owner}:composer`} {...props} />
    <TaskBoardDrawer board={props.taskboard.board} onChange={props.taskboard.change}
      expanded={props.taskboard.open} onToggle={props.taskboard.toggle} glow={props.taskboard.unseen}
      observations={props.taskboard.observations} observationScope="conversation" observationOwnerId={sessionId} />
    {props.agent && owner && <MonsoonCollaborationWorkspace key={owner} agent={props.agent}
      sessionId={sessionId} sessionTitle={sessionTitle} streaming={props.streaming} messages={props.messages}
      activities={activity} inherited={inherited} connection={props.collaborationConnection} teamDispatches={teamDispatches}
      request={collaboration?.owner === owner ? collaboration.request : undefined} onClose={() => setCollaboration(null)} />}
  </>;
}

function Composer(props: MonsoonConversationProps) {
  const { t, locale } = useLocale();
  const [compactSelected, setCompactSelected] = useState(false);
  const value = compactSelected ? '/compact' : props.input;
  const { inputRef } = props.images;
  useLayoutEffect(() => {
    const field = inputRef.current;
    if (!field) return;
    field.style.height = 'auto';
    if (value) field.style.height = `${Math.min(field.scrollHeight, 200)}px`;
    else field.style.removeProperty('height');
  }, [value, inputRef]);
  const ask = findLatestAnswerableAsk(props.messages);
  const route = decidePendingAskInputRoute(ask, props.askFeedback, props.streaming);
  const answerMode = route === 'answer' || route === 'blocked';
  const inputPending = props.human.pending.some(entry => props.human.isWorking(entry.input.id));
  const compacting = props.compacting || props.compaction?.phase === 'running';
  const last = props.messages.at(-1);
  const running = props.streaming && !compacting && last?.role === 'assistant' && !last.streamStopped && !last.ask
    ? last : undefined;
  const commandReason = compactionUnavailable({
    session: !!props.sessions.activeSessionId, busy: props.streaming || answerMode || props.human.busy
      || inputPending,
    compacting,
    images: props.images.drafts.length > 0,
    history: props.messages.some(message => message.role === 'user' || message.role === 'assistant'),
  });
  const send = () => {
    if (!compactSelected) { props.send(); return; }
    if (commandReason) {
      props.images.setError(t(commandReason));
      return;
    }
    setCompactSelected(false);
    props.send('/compact');
  };
  const cancelCompact = () => {
    setCompactSelected(false);
    inputRef.current?.focus({ preventScroll: true });
  };
  return <div className="chat__input-area monsoon-composer conversation-composer-surface"
    style={{ marginRight: props.taskboard.open ? 0 : RAIL_W }}>
    <CompactionStatus activity={props.compaction} />
    <ExecutionStatusBar message={running} locale={locale} />
    <ImageDrafts images={props.images.drafts}
      onRemove={key => props.images.setDrafts(values => values.filter(image => image.key !== key))} />
    {props.images.drafts.length > 1 && <label className="monsoon-composer-image-policy">
      <input type="checkbox" checked={props.images.requireAllImages}
        onChange={event => props.images.setRequireAllImages(event.target.checked)}
        disabled={compacting || props.streaming || answerMode} />
      {t('chat.images.requireAll')}
    </label>}
    {props.images.error && <div className="chat__image-error" role="alert">{props.images.error}</div>}
    {props.stopError && <div className="chat__image-error" role="alert">{props.stopError}</div>}
    {props.human.recoveryError && <div className="chat__image-error" role="alert">{props.human.recoveryError}</div>}
    <div className="chat__input-wrapper">
      <input ref={props.images.fileRef} type="file" accept={IMAGE_ACCEPT} multiple hidden disabled={compactSelected}
        onChange={event => {
          if (!compactSelected) void props.images.addFiles(Array.from(event.target.files ?? []));
          event.target.value = '';
        }} />
      <textarea ref={inputRef} className="chat__input" value={value}
        readOnly={compactSelected}
        onChange={event => props.setInput(event.target.value)}
        onPaste={event => {
          if (compactSelected) { event.preventDefault(); return; }
          if (answerMode && Array.from(event.clipboardData.files)
            .some(file => file.type.startsWith('image/'))) {
            event.preventDefault(); props.images.setError(t('chat.ask.noImages')); return;
          }
          pasteImages(event, props.images.addFiles);
        }}
        onKeyDown={event => {
          if (compactSelected && ['Escape', 'Backspace', 'Delete'].includes(event.key)) {
            event.preventDefault();
            cancelCompact();
          } else if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault(); send();
          }
        }}
        disabled={props.compacting}
        placeholder={props.compacting ? t('chat.page.inputCompacting')
          : props.streaming ? t('chat.page.inputStreaming')
            : answerMode ? t('chat.ask.answerPlaceholder') : t('chat.page.inputPlaceholder')}
        rows={1} aria-label={t('chat.page.inputLabel')} />
    </div>
    <div className="monsoon-composer-tools monsoon-toolbar-actions">
      <button type="button" className="chat__attach-btn work-surface work-control" onClick={() => props.images.fileRef.current?.click()}
        disabled={compactSelected || props.compacting || props.streaming || answerMode}
        aria-busy={props.images.preparing}
        title={props.streaming ? t('chat.page.attachAfterReply') : t('chat.page.attach')}
        aria-label={t('chat.page.attach')}><AttachIcon /></button>
      <MonsoonCommands input={props.input} reason={commandReason}
        onSelect={() => {
          const text = props.input.trim();
          if (text && !'/compact'.startsWith(text)) setCompactSelected(true);
          else props.setInput('/compact');
          props.images.inputRef.current?.focus();
        }} />
      {compactSelected && <button type="button" className="monsoon-model-control work-surface work-control"
        title={`${t('chat.page.returnToDraft')} (Esc)`}
        onClick={cancelCompact}>
        {t('chat.page.returnToDraft')}
      </button>}
      <div className="monsoon-composer-send">
        <MonsoonComposerSettings models={props.models} model={props.selectedModel} onChangeModel={props.setSelectedModel}
          collaborationKey={props.agent ? `${props.agent.id}/${props.sessions.activeSessionId}` : undefined}
          sessions={props.sessions} onChangeMode={props.onChangeCollaborationMode}
          modeLocked={props.collaborationModeLocked || props.streaming || compacting || inputPending || route !== 'new'} />
        <ComposerActions {...props} input={value} send={send}
          english={locale === 'en-US'} route={route} commandReason={commandReason} />
      </div>
    </div>
  </div>;
}

function ComposerActions(props: MonsoonConversationProps & {
  english: boolean; route: ReturnType<typeof decidePendingAskInputRoute>; commandReason: ReturnType<typeof compactionUnavailable> }) {
  const { t } = useLocale();
  if (props.compacting) return <button className="chat__stop-btn work-surface work-control" onClick={props.stop}
    title={props.english ? 'Stop compaction' : '中止压缩'} aria-label={props.english ? 'Stop compaction' : '中止压缩'}>
    <StopIcon /></button>;
  if (props.route === 'blocked') return <>
    {props.streaming && <button className="chat__stop-btn work-surface work-control" onClick={props.stop}
      title={t('chat.page.stop')}><StopIcon /></button>}
    <button className="chat__send-btn work-surface work-control" disabled title={t('chat.ask.checking')}
      aria-label={t('chat.ask.sendAnswer')}><SendIcon /></button>
  </>;
  if (props.streaming) return <>
    <button className="chat__stop-btn work-surface work-control" onClick={props.stop} title={t('chat.page.stop')}><StopIcon /></button>
    <button className="chat__send-btn work-surface work-control" onClick={() => props.send()}
      disabled={!props.input.trim() || props.human.busy || props.images.preparing || (props.input.trim() === '/compact' && !!props.commandReason)}
      title={props.english ? 'Send human steering' : '发送插话'}
      aria-label={props.english ? 'Send human steering' : '发送插话'}><SendIcon /></button>
  </>;
  const sendLabel = t(props.route === 'answer' ? 'chat.ask.sendAnswer' : 'chat.page.send');
  return <button className="chat__send-btn work-surface work-control" onClick={() => props.send()}
    disabled={props.sessions.collaborationSaving || props.images.preparing || (!props.input.trim() && !props.images.drafts.length)
      || (props.input.trim() === '/compact' && !!props.commandReason)}
    title={sendLabel} aria-label={sendLabel}><SendIcon /></button>;
}

function pasteImages(event: React.ClipboardEvent, add: (files: File[]) => Promise<void>) {
  const files = Array.from(event.clipboardData.files).filter(file => file.type.startsWith('image/'));
  if (files.length) { event.preventDefault(); void add(files); }
}
const EmptyIcon = () => <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1" opacity="0.3"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" /></svg>;
const SendIcon = () => <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="22" y1="2" x2="11" y2="13" /><polygon points="22 2 15 22 11 13 2 9 22 2" /></svg>;
const StopIcon = () => <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="1" /></svg>;
const AttachIcon = () => <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21.4 11.6 12 21a6 6 0 0 1-8.5-8.5l10-10a4 4 0 0 1 5.7 5.7l-10 10a2 2 0 0 1-2.8-2.8l9.3-9.3" /></svg>;

const emptyStyle: React.CSSProperties = { flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 'var(--space-4)', color: 'var(--color-text-tertiary)', textShadow: 'var(--text-halo)' };
