import { useId, useState, type ReactNode } from 'react';
import AskCard from '../../../components/chat/AskCard';
import ReasoningBlock from '../../../components/chat/ReasoningBlock';
import { renderTextWithCode } from '../../../engine/markdown';
import { useLocale } from '../../../i18n/LocaleContext';
import { BlockRows } from './CycloneBlockRows';
import type { CycloneDispatch } from './dispatch-timeline';
import type { DisplayMessage } from './messageDisplay';
import type { SeatTurn } from './seat-turn-projection';
import { useContactActivity } from './ContactActivityScope';
import './cyclone-seat-turn.css';
import './cyclone-conversation.css';
import type { ToolMediaScope } from '../../../engine/tool-media';
import { useProcessFade } from '../../../components/chat/useProcessFade';
import { CompactionHistory } from '../../../components/common/CompactionHistory';
import { compactedSeatTurns } from './compacted-turns';
import { LiveTextInk } from '../../../components/common/StreamInkText';
import { StreamCaret, StreamGlyph } from '../../../components/common/StreamGlyph';
import CycloneStreamFeedback from './CycloneStreamFeedback';
import type { CycloneStreamState } from './cyclone-stream-feedback';

interface Props {
  turn: SeatTurn;
  dispatches: CycloneDispatch[];
  streaming?: boolean;
  streamFeedback?: CycloneStreamState;
  editing?: boolean;
  editContent?: string;
  onEditContent?: (value: string) => void;
  onStartEdit?: (message: DisplayMessage) => void;
  onSaveEdit?: () => void;
  onCancelEdit?: () => void;
  onDelete?: (message: DisplayMessage) => void;
  onAskReply: (answer: string) => void;
  mediaScope?: ToolMediaScope;
  continued?: boolean;
  arrivalId?: string;
}

export default function SeatTurnCard(props: Props) {
  const { t } = useLocale();
  const { turn, streaming = false, dispatches, onAskReply } = props;
  const feedback = streaming ? props.streamFeedback : undefined;
  if (props.editing && turn.actionMessage) return <TurnEditor {...props} />;
  const parts = compactedSeatTurns(turn);
  if (parts.length > 1) return <>{parts.map(part => <div key={part.turn.id} style={{ display: 'contents' }}>
    {part.boundary && <CompactionHistory data-cyclone-message={`compact/${part.boundary.id}`} content={part.boundary.summary} handoff />}
    {(part.turn.workSegments.length > 0 || part.turn.finalContent || part.turn.questions?.length || part.turn.reasoning || (!part.continued && streaming))
      && <SeatTurnCard {...props} turn={part.turn} continued={part.continued}
        arrivalId={part.boundary ? `${props.arrivalId ?? turn.id}/${part.boundary.id}` : props.arrivalId}
        streaming={!part.continued && streaming} />}
  </div>)}</>;
  const arrivalId = props.arrivalId ?? turn.id;
  const actions = !streaming && turn.actionMessage ? (
    <div className="chat__bubble-actions">
      <button className="chat__msg-action-btn" title={t('chat.editMessage')} aria-label={t('chat.editMessage')}
        onClick={() => props.onStartEdit?.(turn.actionMessage!)}>✏</button>
      <button className="chat__msg-action-btn chat__msg-action-btn--danger" title={t('chat.deleteMessage')} aria-label={t('chat.deleteMessage')}
        onClick={() => props.onDelete?.(turn.actionMessage!)}>🗑</button>
    </div>
  ) : null;
  return (
    <div data-cyclone-message={arrivalId} data-cyclone-streaming={streaming || undefined}
      className="chat__message chat__message--assistant cyclone-seat-turn cyclone-reading-turn">
      <div className="chat__avatar">AI</div>
      <LiveTextInk active={streaming}>
        <div className="cyclone-seat-turn__bubble cyclone-reading-turn__content">
          {turn.reasoning && <ReasoningBlock reasoning={turn.reasoning}
            isStreaming={feedback?.phase === 'reasoning'} preview trackEdgeDistance />}
          <SeatTurnWorklog idPrefix={arrivalId} turn={turn} dispatches={dispatches} streaming={streaming} mediaScope={props.mediaScope} continued={props.continued} />
          {feedback && <CycloneStreamFeedback status={feedback} className="cyclone-stream-phase" floating />}
          {turn.finalContent && <div className="chat__bubble md-bubble cyclone-seat-turn__answer cyclone-reading-turn__answer">
            {renderTextWithCode(turn.finalContent, `${arrivalId}-answer`,
              <StreamCaret active={feedback?.phase === 'model-output' && !turn.questions?.length} />)}
          </div>}
          {!!turn.questions?.length && <div className="cyclone-seat-turn__questions">
            {turn.questions.map((question, index) => <AskCard key={index} question={question.question}
              options={question.options} answered={question.answered} reply={question.reply} onReply={onAskReply} />)}
          </div>}
          {actions}
        </div>
      </LiveTextInk>
    </div>
  );
}

function SeatTurnWorklog({ idPrefix, turn, dispatches, streaming, mediaScope, continued }: {
  idPrefix: string;
  turn: SeatTurn;
  dispatches: CycloneDispatch[];
  streaming: boolean;
  mediaScope?: ToolMediaScope;
  continued?: boolean;
}) {
  const { t, locale } = useLocale();
  const id = useId();
  const [open, setOpen] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const { viewport, content } = useProcessFade(!!turn.workSegments.length && open, expanded, streaming, true);
  const contacts = useContactActivity(turn.workSegments.flatMap(segment => segment.blocks)
    .flatMap(block => block.kind === 'contact' ? [block] : []));
  const segments = turn.workSegments.map(segment => ({ ...segment,
    blocks: segment.blocks.map(block => block.kind === 'contact' ? { ...block, ...contacts.resolve(block) } : block) }));
  if (!turn.workSegments.length) return null;
  const blocks = segments.flatMap(segment => segment.blocks);
  const failed = blocks.filter(block => 'status' in block && block.status === 'error').length;
  const running = streaming || blocks.some(block => 'status' in block && block.status === 'running');
  const activeBlock = running ? blocks.findLast(block => 'status' in block && block.status === 'running') : undefined;
  const state = continued ? (locale === 'en-US' ? 'Continued' : '已接续') : failed ? t('cyclone.activity.failed', { count: failed })
    : running ? t('cyclone.activity.running') : t('cyclone.activity.completed');
  return (
    <section className="cyclone-seat-turn__worklog cyclone-reading-worklog">
      <div className="cyclone-seat-turn__worklog-toolbar">
      <button type="button" className="cyclone-seat-turn__worklog-summary" aria-expanded={open}
        aria-controls={id} onClick={() => setOpen(value => !value)}>
        <span className="cyclone-seat-turn__worklog-arrow" aria-hidden="true">▶</span>
        <svg className="cyclone-seat-turn__worklog-icon" width="14" height="14" viewBox="0 0 24 24"
          fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M14.5 6.5a4.5 4.5 0 0 0-6 6L3 18a2.1 2.1 0 0 0 3 3l5.5-5.5a4.5 4.5 0 0 0 6-6l-3 3-3-3z" />
        </svg>
        <span className="cyclone-seat-turn__worklog-title">{t('cyclone.activity.worklog')}{blocks.length ? ` · ${t('cyclone.activity.operations', { count: blocks.length })}` : ''}</span>
        <span className="cyclone-seat-turn__worklog-state">{state}</span>
        {running && <span className="thinking-card__tool-spinner" aria-hidden="true">
          <StreamGlyph kind={activeBlock ? 'tool' : 'waiting'}
            tool={activeBlock?.kind === 'tool' ? activeBlock.tool : activeBlock?.kind} active={streaming} />
        </span>}
      </button>
      {open && <button type="button" className="cyclone-seat-turn__worklog-height" aria-controls={id}
        aria-pressed={expanded} onClick={() => setExpanded(value => !value)}>{expanded
          ? (locale === 'en-US' ? 'Limit height' : '限高预览')
          : (locale === 'en-US' ? 'Full height' : '完整高度')}</button>}
      </div>
      <div id={id} ref={viewport} hidden={!open} className={`cyclone-seat-turn__worklog-body${expanded ? ' is-expanded' : ''} process-scroll-edges`}
        tabIndex={0} role="region" aria-label={t('cyclone.activity.worklog')}>
        <div ref={content} className="cyclone-reading-worklog__content">
        {contacts.error && <p role="status" className="agent-detail__error">{contacts.error}</p>}
        {segments.map((segment, index) => (
          <SeatTurnSegment key={index} id={`${idPrefix}-work-${index}`}
            content={segment.content} blocks={segment.blocks} dispatches={dispatches}
            mediaScope={mediaScope} />
        ))}
        </div>
      </div>
    </section>
  );
}

function SeatTurnSegment({ id, content, blocks, dispatches, mediaScope }: {
  id: string;
  content: string;
  blocks: SeatTurn['workSegments'][number]['blocks'];
  dispatches: CycloneDispatch[];
  mediaScope?: ToolMediaScope;
}) {
  return <>
    {content && <div className="cyclone-seat-turn__work-note">{renderTextWithCode(content, id)}</div>}
    {!!blocks.length && <BlockRows blocks={blocks} prefix={id} dispatches={dispatches} mediaScope={mediaScope} />}
  </>;
}

function TurnEditor(props: Props): ReactNode {
  const { t } = useLocale();
  return (
    <div className="chat__message chat__message--assistant cyclone-seat-turn">
      <div className="chat__avatar">AI</div>
      <div className="chat__bubble chat__bubble--editing cyclone-seat-turn__bubble">
        <textarea className="chat__edit-textarea" value={props.editContent || ''}
          onChange={event => props.onEditContent?.(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Escape') props.onCancelEdit?.();
            if (event.key === 'Enter' && event.ctrlKey) props.onSaveEdit?.();
          }} rows={4} autoFocus />
        <div className="chat__edit-actions"><button onClick={props.onSaveEdit}>{t('common.save')}</button><button onClick={props.onCancelEdit}>{t('common.cancel')}</button></div>
      </div>
    </div>
  );
}
