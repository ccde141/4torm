import { CycloneMessageTime } from './CycloneMessageTime';
import { useId, useMemo, useState } from 'react';
import { toolOutputSummary } from '../../../engine/text-display/tool-output';
import { useLocale } from '../../../i18n/LocaleContext';
import { renderTextWithCode } from '../../../engine/markdown';
import ReasoningBlock from '../../../components/chat/ReasoningBlock';
import type { FeedMsg } from './room-stream-events';
import type { FeedTool, RoomReplySegment } from './room-reply-segments';
import { splitTurnSegments } from './cyclone-room-turn';
import DispatchCard from './DispatchCard';
import type { CycloneDispatch } from './dispatch-timeline';
import type { DispatchAction } from './useWorkshopDispatches';
import './cyclone-room-turn.css';
import './cyclone-conversation.css';
import { CompactionHistory } from '../../../components/common/CompactionHistory';
import { contactStateLabel, projectContactResult } from './contact-result';
import { useContactActivity } from './ContactActivityScope';
import type { ToolMediaScope } from '../../../engine/tool-media';
import ToolResultImages from '../../../components/common/ToolResultImages';
import { useProcessFade } from '../../../components/chat/useProcessFade';
import { ProcessScrollText } from '../../../components/chat/ProcessScrollText';
import { compactedRoomTurns } from './compacted-turns';
import { LiveTextInk } from '../../../components/common/StreamInkText';
import CycloneToolActivityList from './CycloneToolActivityList';
import CycloneStreamFeedback from './CycloneStreamFeedback';
import { StreamCaret, StreamGlyph } from '../../../components/common/StreamGlyph';

export default function RoomFeedRow(props: {
  arrivalId?: string; m: FeedMsg; idx: number; prefix: string; editing: boolean; editContent: string;
  onEditContent: (value: string) => void; onStartEdit: () => void; onSaveEdit: () => void;
  onCancelEdit: () => void; onDelete: () => void;
  dispatches: CycloneDispatch[]; highlightedId: string | null;
  onDispatchAction: (id: string, action: DispatchAction) => Promise<void>;
  onOpenSeat: (seatId: string) => void;
  mediaScope?: ToolMediaScope;
}) {
  const { m, idx, prefix, editing, editContent, onEditContent, onStartEdit, onSaveEdit, onCancelEdit,
    onDelete, dispatches, highlightedId, onDispatchAction, onOpenSeat, mediaScope } = props;
  const { t } = useLocale();
  const arrivalId = props.arrivalId ?? m.turnId ?? (m.isHuman && m.timestamp !== undefined ? `human/${m.timestamp}` : m.key);
  const [dispatchOpen, setDispatchOpen] = useState(false);
  const speakerLabel = m.speaker === '系统' ? t('cyclone.roomFeed.system')
    : m.speaker === '归档摘要' ? t('cyclone.roomFeed.archiveSpeaker') : m.speaker;
  if (m.kind === 'membership') {
    return (
      <div data-cyclone-message={arrivalId} className={`cyclone-membership-event cyclone-membership-event--${m.membershipAction || 'joined'}`} role="status">
        <span className="cyclone-membership-event__mark" aria-hidden="true" />
        <span>{m.content}</span>
      </div>
    );
  }
  if (m.kind === 'dispatch-result') {
    return (
      <div data-cyclone-message={arrivalId} className="chat__message chat__message--user cyclone-dispatch-result">
        <div className="chat__avatar">{t('cyclone.roomFeed.dispatchAvatar')}</div>
        <div className="chat__bubble">
          <button type="button" className="cyclone-dispatch-result__trigger"
            aria-expanded={dispatchOpen} onClick={() => setDispatchOpen(value => !value)}>
            <span>{dispatchOpen ? '▼' : '▶'}</span>
            <strong>{t('cyclone.roomFeed.included')}</strong>
          </button>
          {dispatchOpen && (
            <div className="chat__content cyclone-dispatch-result__body">
              {renderTextWithCode(m.content, `room-${prefix}d-${idx}`)}
            </div>
          )}
        </div>
      </div>
    );
  }
  if (editing) {
    return (
      <div data-cyclone-message={arrivalId} className={`chat__message chat__message--${m.isHuman ? 'user' : 'assistant'}`}>
        <div className="chat__avatar">{m.isHuman ? t('chat.you') : speakerLabel.slice(0, 2)}</div>
        <div className="chat__bubble chat__bubble--editing">
          <textarea className="chat__edit-textarea" value={editContent} onChange={e => onEditContent(e.target.value)}
            onKeyDown={e => { if (e.key === 'Escape') onCancelEdit(); if (e.key === 'Enter' && e.ctrlKey) onSaveEdit(); }} rows={4} autoFocus />
          <div className="chat__edit-actions"><button onClick={onSaveEdit}>{t('common.save')}</button><button onClick={onCancelEdit}>{t('common.cancel')}</button></div>
        </div>
      </div>
    );
  }
  const parts = compactedRoomTurns(m);
  if (parts.length > 1) return <>{parts.map(part => <div key={part.message.key} style={{ display: 'contents' }}>
    {part.boundary && <CompactionHistory data-cyclone-message={`compact/${part.boundary.id}`} content={part.boundary.summary} handoff />}
    {(part.message.segments?.length || part.message.reasoning || part.message.content || part.message.streaming)
      ? <RoomFeedRow {...props} m={part.message} arrivalId={part.boundary ? `${arrivalId}/${part.boundary.id}` : arrivalId} /> : null}
  </div>)}</>;
  const actions = m.sourceIndex === undefined ? null : (
    <div className="chat__bubble-actions">
      <button className="chat__msg-action-btn" title={t('common.edit')} aria-label={t('chat.editMessage')} onClick={onStartEdit}>✏</button>
      <button className="chat__msg-action-btn chat__msg-action-btn--danger" title={t('common.delete')} aria-label={t('chat.deleteMessage')} onClick={onDelete}>🗑</button>
    </div>
  );
  if (m.isArchiveSummary) return <CompactionHistory data-cyclone-message={arrivalId} content={m.content} handoff={!!m.compactionId}>{actions}</CompactionHistory>;
  if (m.isHuman) {
    return (
      <div data-cyclone-message={arrivalId} className="chat__message chat__message--user">
        <div className="chat__avatar">{t('chat.you')}</div>
        <div className="chat__bubble"><div className="chat__content">{renderTextWithCode(m.content, `room-${prefix}u-${idx}`)}</div><CycloneMessageTime timestamp={m.timestamp} />{actions}</div>
      </div>
    );
  }

  const { workSegments, finalContent } = splitTurnSegments(m);
  const feedback = m.streaming ? m.streamFeedback : undefined;
  return (
    <div data-cyclone-message={arrivalId} data-cyclone-streaming={m.streaming || undefined}
      className="chat__message chat__message--assistant cyclone-room-turn cyclone-reading-turn">
      <div className="chat__avatar">{m.isArchiveSummary ? t('cyclone.roomFeed.archiveAvatar') : speakerLabel.slice(0, 2)}</div>
      <LiveTextInk active={!!m.streaming}>
        <div className="cyclone-room-turn__bubble cyclone-reading-turn__content">
          <div className="conv__speaker-label">{speakerLabel}</div>
          {m.reasoning && <ReasoningBlock reasoning={m.reasoning}
            isStreaming={feedback?.phase === 'reasoning'} preview trackEdgeDistance />}
          <CycloneTurnWorklog segments={workSegments} dispatches={dispatches}
            streaming={!!m.streaming}
            continued={m.continued}
            mediaScope={mediaScope}
            highlightedId={highlightedId} onDispatchAction={onDispatchAction} onOpenSeat={onOpenSeat}
            idPrefix={`room-${arrivalId}-work`} />
          {feedback && <CycloneStreamFeedback status={feedback} className="cyclone-stream-phase" floating />}
          {finalContent && <div className="chat__bubble chat__content cyclone-room-turn__answer cyclone-reading-turn__answer">
            {renderTextWithCode(finalContent, `room-${arrivalId}-answer`,
              <StreamCaret active={feedback?.phase === 'model-output'} />)}
          </div>}
          {!m.streaming && actions}
        </div>
      </LiveTextInk>
    </div>
  );
}

function CycloneTurnWorklog({ segments, dispatches, highlightedId, onDispatchAction, onOpenSeat, idPrefix, mediaScope, streaming, continued }: {
  segments: RoomReplySegment[];
  dispatches: CycloneDispatch[];
  highlightedId: string | null;
  onDispatchAction: (id: string, action: DispatchAction) => Promise<void>;
  onOpenSeat: (seatId: string) => void;
  idPrefix: string;
  mediaScope?: ToolMediaScope;
  streaming: boolean;
  continued?: boolean;
}) {
  const { t, locale } = useLocale();
  const id = useId();
  const [open, setOpen] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const { viewport, content } = useProcessFade(!!segments.length && open, expanded, streaming, true);
  const contacts = useContactActivity(segments.flatMap(segment => segment.kind === 'tools' ? segment.tools : [])
    .filter(tool => tool.tool === 'contact' || tool.tool === 'contact_read')
    .map(tool => projectContactResult(tool.result, tool.status === 'error' ? false : undefined)));
  const projected = segments.map(segment => segment.kind !== 'tools' ? segment : { ...segment,
    tools: segment.tools.map(tool => {
      if (tool.tool !== 'contact' && tool.tool !== 'contact_read') return tool;
      const result = contacts.resolve(projectContactResult(tool.result, tool.status === 'error' ? false : undefined));
      return result.deliveryState ? { ...tool, status: result.status,
        result: JSON.stringify({ contactId: result.communicationId, status: result.deliveryState,
          delivered: result.delivered, reply: result.reply, replyTruncated: result.replyTruncated }) } : tool;
    }) });
  const tools = projected.flatMap(segment => segment.kind === 'tools' ? segment.tools : [])
    .map(tool => tool.tool === 'contact' || tool.tool === 'contact_read'
      ? { ...tool, status: projectContactResult(tool.result, tool.status === 'error' ? false : undefined).status } : tool);
  const operationCount = tools.length + segments.filter(segment => segment.kind === 'dispatch').length;
  const failed = tools.filter(tool => tool.status === 'error').length;
  const activeTool = tools.findLast(tool => tool.status === 'running');
  const running = streaming || !!activeTool;
  if (!segments.length) return null;
  const state = continued ? (locale === 'en-US' ? 'Continued' : '已接续') : failed ? t('cyclone.activity.failed', { count: failed })
    : running ? t('cyclone.activity.running') : t('cyclone.activity.completed');
  return (
    <section className="cyclone-room-turn__worklog cyclone-reading-worklog">
      <div className="cyclone-room-turn__worklog-toolbar">
      <button type="button" className="cyclone-room-turn__worklog-summary" aria-expanded={open}
        aria-controls={id} onClick={() => setOpen(value => !value)}>
        <span className="cyclone-room-turn__worklog-arrow" aria-hidden="true">▶</span>
        <svg className="cyclone-room-turn__worklog-icon" width="14" height="14" viewBox="0 0 24 24"
          fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M14.5 6.5a4.5 4.5 0 0 0-6 6L3 18a2.1 2.1 0 0 0 3 3l5.5-5.5a4.5 4.5 0 0 0 6-6l-3 3-3-3z" />
        </svg>
        <span className="cyclone-room-turn__worklog-title">{t('cyclone.activity.worklog')}{operationCount ? ` · ${t('cyclone.activity.operations', { count: operationCount })}` : ''}</span>
        <span className="cyclone-room-turn__worklog-state">{state}</span>
        {running && <span className="thinking-card__tool-spinner" aria-hidden="true">
          <StreamGlyph kind={activeTool ? 'tool' : 'waiting'} tool={activeTool?.tool} active={streaming} />
        </span>}
      </button>
      {open && <button type="button" className="cyclone-room-turn__worklog-height" aria-controls={id}
        aria-pressed={expanded} onClick={() => setExpanded(value => !value)}>{expanded
          ? (locale === 'en-US' ? 'Limit height' : '限高预览')
          : (locale === 'en-US' ? 'Full height' : '完整高度')}</button>}
      </div>
      <div id={id} ref={viewport} hidden={!open} className={`cyclone-room-turn__worklog-body${expanded ? ' is-expanded' : ''} process-scroll-edges`}
        tabIndex={0} role="region" aria-label={t('cyclone.activity.worklog')}>
        <div ref={content} className="cyclone-reading-worklog__content">
        {contacts.error && <p role="status" className="agent-detail__error">{contacts.error}</p>}
        {projected.map((segment, segmentIndex) => {
          if (segment.kind === 'text') return (
            <div key={segmentIndex} className="cyclone-room-turn__work-note">
              {renderTextWithCode(segment.content, `${idPrefix}-${segmentIndex}`)}
            </div>
          );
          if (segment.kind === 'tools') return <CycloneToolActivityList key={segmentIndex}
            items={segment.tools} renderItem={(tool, toolIndex) => (
              <CycloneTurnToolItem key={toolIndex} tool={tool} mediaScope={mediaScope} />
            )} />;
          if (segment.kind === 'compaction') return null;
          const item = dispatches.find(dispatch => dispatch.id === segment.dispatchId);
          return item ? <DispatchCard key={segment.dispatchId} item={item}
            highlighted={highlightedId === item.id}
            onAction={action => onDispatchAction(item.id, action)}
            onOpenSeat={() => onOpenSeat(item.targetSeatId)} /> : null;
        })}
        </div>
      </div>
    </section>
  );
}

function CycloneTurnToolItem({ tool, mediaScope }: { tool: FeedTool; mediaScope?: ToolMediaScope }) {
  const { t, locale } = useLocale();
  const [expanded, setExpanded] = useState(false);
  const contact = tool.tool === 'contact' || tool.tool === 'contact_read'
    ? projectContactResult(tool.result, tool.status === 'error' ? false : undefined) : null;
  const status = contact?.status ?? tool.status;
  const running = status === 'running';
  const output = useMemo(() => toolOutputSummary(tool.result ?? '', true), [tool.result]);
  const summary = output.lines > 1 ? t('chat.tool.lineCount', { count: output.lines }) : output.preview;
  return (
    <div className={`cyclone-room-turn__tool cyclone-room-turn__tool--${status}`}>
      <button type="button" className="cyclone-room-turn__tool-trigger"
        aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
        <span className={`cyclone-room-turn__tool-arrow${expanded ? ' cyclone-room-turn__tool-arrow--open' : ''}`}>▶</span>
        <code>{tool.tool}</code>
        <span className="cyclone-room-turn__tool-state" data-tool-result={tool.result === undefined ? undefined : status}>{contact && contactStateLabel(contact, locale)
          || (running ? t('chat.tool.runningShort') : status === 'error' ? t('cyclone.roomFeed.toolFailed') : summary || t('chat.tool.completed'))}</span>
        {running && <span className="thinking-card__tool-spinner" aria-hidden="true">
          <StreamGlyph kind="tool" tool={tool.tool} />
        </span>}
      </button>
      {expanded && (
        <div className="cyclone-room-turn__tool-body">
          {Object.keys(tool.args).length > 0 && <ToolDetail label={t('chat.tool.params')} value={JSON.stringify(tool.args, null, 2)} />}
          {tool.result && <ToolDetail label={t('chat.tool.result')} value={tool.result} />}
          {contact?.replyTruncated && <p role="status">{locale === 'en-US'
            ? 'Long reply: showing the first part.' : '回复较长，当前显示前段。'}</p>}
        </div>
      )}
      {mediaScope && !!tool.toolImages?.length && <ToolResultImages images={tool.toolImages} scope={mediaScope} />}
    </div>
  );
}

function ToolDetail({ label, value }: { label: string; value: string }) {
  return <section className="cyclone-room-turn__tool-detail">
    <div>{label}</div>
    <ProcessScrollText label={label} text={value} maxHeight={200} />
  </section>;
}
