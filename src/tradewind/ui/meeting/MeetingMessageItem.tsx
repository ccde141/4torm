import BoundedText from '../../../engine/text-display/BoundedText';
import { LiveTextInk } from '../../../components/common/StreamInkText';
import { StreamCaret, StreamGlyph } from '../../../components/common/StreamGlyph';
import { memo, useMemo, useState } from 'react';
import { renderTextWithCode } from '../../../engine/markdown';
import { computeDiffView, type DiffLine } from '../../../utils/diff';
import type { MeetingMessage, ToolStep } from './meeting-client';
import { useLocale } from '../../../i18n/LocaleContext';
import { CompactedHistory } from '../CompactedHistory';
import { isCompactedHistory } from '../compaction-events';
import type { ToolMediaScope } from '../../../engine/tool-media';
import ToolResultImages from '../../../components/common/ToolResultImages';
import { splitMeetingCompactions } from './meeting-compaction';
import type { ReplyPhase } from '../chat/reply-feedback';

interface Props {
  msg: MeetingMessage;
  mediaScope?: ToolMediaScope;
  continued?: boolean;
  motionId?: string;
  phase?: ReplyPhase;
}

function getFileEdit(step: ToolStep): { path: string; before: string; after: string } | null {
  const args = step.args || {};
  const str = (value: unknown) => value == null ? '' : String(value);
  const path = str(args.filePath || args.file_path || args.path);
  if (step.tool === 'edit_file') {
    return {
      path,
      before: str(args.oldString || args.old_str || args.oldStr),
      after: str(args.newString || args.new_str || args.newStr),
    };
  }
  if (step.tool === 'write_file') {
    return { path, before: str(step.diff?.before), after: str(args.content) };
  }
  return null;
}

function DiffRows({ lines }: { lines: DiffLine[] }) {
  const { t } = useLocale();
  return (
    <div className="tw-meeting-tool__diff">
      {lines.slice(0, 400).map((line, index) => {
        const background = line.type === 'add' ? 'rgba(46,160,67,0.14)'
          : line.type === 'del' ? 'rgba(248,81,73,0.14)' : 'transparent';
        const edge = line.type === 'add' ? '#2ea043' : line.type === 'del' ? '#f85149' : 'transparent';
        const sign = line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' ';
        return (
          <div key={index} style={{ display: 'flex', background, borderLeft: `2px solid ${edge}`, fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)', lineHeight: 1.5 }}>
            <span style={{ width: '1.2em', flexShrink: 0, textAlign: 'center', color: 'var(--color-text-tertiary)' }}>{sign}</span>
            <span style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', paddingRight: 'var(--space-2)' }}>{line.text || ' '}</span>
          </div>
        );
      })}
      {lines.length > 400 && (
        <div style={{ padding: 'var(--space-1) var(--space-2)', fontSize: 'var(--text-xs)', color: 'var(--color-text-tertiary)' }}>
          {t('tradewind.meeting.tools.hiddenLines', { count: lines.length - 400 })}
        </div>
      )}
    </div>
  );
}

const ToolBubble = memo(function ToolBubble({ step, mediaScope, part }: { step: ToolStep; mediaScope?: ToolMediaScope; part: string }) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const status = step.status ?? (step.result !== undefined ? 'done' : 'unconfirmed');
  const icon = status === 'error' ? '✗' : status === 'unconfirmed' ? '?' : '✓';
  const edit = getFileEdit(step);
  // Headers also render while collapsed: bound the LCS before allocating it.
  const view = useMemo(() => edit ? computeDiffView(edit.before, edit.after) : null,
    [edit?.before, edit?.after]);
  const stat = view ?? { add: 0, del: 0 };

  return (
    <div className={`tw-meeting-tool tw-meeting-tool--${status}`} data-tw-stream-part={part}>
      <button className="tw-meeting-tool__header" onClick={() => setOpen(value => !value)} aria-expanded={open}>
        <span className="tw-meeting-tool__arrow">{open ? '▼' : '▶'}</span>
        <span className={`tw-meeting-tool__icon tw-meeting-tool__icon--${status}`}
          title={status === 'unconfirmed' ? t('tradewind.chat.feedback.unconfirmedTool') : undefined}
          data-tw-stream-part={step.result !== undefined ? `${part}/status` : undefined}>
          {status === 'running' ? <StreamGlyph kind="tool" tool={step.tool} /> : icon}
        </span>
        <span className="tw-meeting-tool__name">{step.tool}</span>
        {edit?.path && <span className="tw-meeting-tool__path">{edit.path}</span>}
        {stat.add > 0 && <span style={{ color: '#2ea043', fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)' }}>+{stat.add}</span>}
        {stat.del > 0 && <span style={{ color: '#f85149', fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)' }}>-{stat.del}</span>}
      </button>
      {mediaScope && !!step.toolImages?.length && <ToolResultImages images={step.toolImages} scope={mediaScope} />}
      {open && (
        <div className="tw-meeting-tool__detail">
          <div className="tw-meeting-tool__section">
            <span className="tw-meeting-tool__label">{edit ? 'Diff' : t('tradewind.meeting.tools.params')}</span>
            {view ? (view.tooLarge
              ? <div>{t('tradewind.chat.diff.tooLarge', { deleted: view.del, added: view.add })}</div>
              : <DiffRows lines={view.lines} />) : <pre><BoundedText text={(JSON.stringify(step.args, null, 2)) ?? ''} /></pre>}
          </div>
          {step.result !== undefined && (
            <div className="tw-meeting-tool__section" data-tw-stream-part={`${part}/result`}>
              <span className="tw-meeting-tool__label">{t('tradewind.meeting.tools.result')}</span>
              <pre><BoundedText text={(step.result || t('tradewind.meeting.tools.noOutput')) ?? ''} /></pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
});

export const MeetingMessageItem = memo(function MeetingMessageItem({ msg, mediaScope, continued, phase, motionId = `public/${msg.timestamp}` }: Props) {
  const { t, locale } = useLocale();
  if (msg.speaker === '系统' && isCompactedHistory(msg.content)) return <CompactedHistory content={msg.content} handoff={!!msg.compactionId}
    motion={{ 'data-tw-message': msg.compactionId ? `compact/${msg.compactionId}` : motionId }} />;
  if (msg.speaker === '人类') {
    return (
      <div className="tw-meeting-msg tw-meeting-msg--user" data-tw-message={motionId} data-chat-arrival-origin="right">
        <span className="tw-meeting-msg__content">
          {renderTextWithCode(msg.content, `mtg-u-${msg.timestamp}`)}
        </span>
      </div>
    );
  }
  if (msg.noReply) {
    return (
      <div className="tw-meeting-msg tw-meeting-msg--no-reply" data-tw-message={motionId}>
        <span className="tw-meeting-msg__speaker">{msg.speaker}</span>
        <span className="tw-meeting-msg__no-reply">{t('tradewind.meeting.noReply')}</span>
      </div>
    );
  }
  const parts = splitMeetingCompactions(msg);
  if (parts.length > 1) return <>{parts.map((part, index) => <div key={part.boundary?.id ?? index} style={{ display: 'contents' }}>
    {part.boundary && <CompactedHistory content={part.boundary.summary} handoff
      motion={{ 'data-tw-message': `compact/${part.boundary.id}` }} />}
    {(part.message.content || part.message.reasoning || part.message.toolCalls?.length || part.message.streaming)
      ? <MeetingMessageItem msg={part.message} mediaScope={mediaScope} continued={part.continued}
        phase={part.continued ? undefined : phase} motionId={part.boundary ? `${motionId}/${part.boundary.id}` : motionId} /> : null}
  </div>)}</>;

  const content = msg.content.trim();
  const tools = msg.toolCalls || [];
  return (
    <div className="tw-meeting-msg" data-tw-message={content || msg.reasoning || tools.length ? motionId : undefined}
      data-tw-streaming={msg.streaming || undefined}>
      <span className="tw-meeting-msg__speaker">{msg.speaker}{continued && ` · ${locale === 'en-US' ? 'Continued' : '已接续'}`}</span>
      {msg.reasoning && <ThinkBlock content={msg.reasoning} streaming={msg.streaming} reasoning={phase === 'reasoning'} />}
      {tools.map((step, index) => <ToolBubble key={index} step={step} mediaScope={mediaScope} part={`tool/${index}`} />)}
      {content && (
        <span className="tw-meeting-msg__content" data-tw-stream-part="answer">
          <LiveTextInk active={!!msg.streaming}>{renderTextWithCode(content, `mtg-a-${motionId}`,
            <StreamCaret active={!!msg.streaming && phase === 'streaming'} />)}</LiveTextInk>
        </span>
      )}
      {!content && !msg.reasoning && msg.streaming && tools.length === 0 && phase === 'waiting'
        && <span className="tw-meeting-msg__content"><StreamGlyph kind="waiting" /></span>}
    </div>
  );
});

const ThinkBlock = memo(function ThinkBlock({ content, streaming = false, reasoning }: {
  content: string; streaming?: boolean; reasoning: boolean;
}) {
  const { t } = useLocale();
  const [open, setOpen] = useState(streaming);
  return (
    <div className="tw-meeting-think" data-tw-stream-part="reasoning">
      <button className="tw-meeting-think__trigger" onClick={() => setOpen(value => !value)} aria-expanded={open}>
        <span className="tw-meeting-think__arrow">{open ? '▼' : '▶'}</span>
        <span className="tw-meeting-think__label">{t('tradewind.meeting.reasoning')}</span>
        <StreamGlyph kind="reasoning" active={reasoning} />
      </button>
      {open && <div className="tw-meeting-think__body">
        <LiveTextInk active={streaming}><BoundedText text={content} followTail={streaming} /></LiveTextInk>
      </div>}
    </div>
  );
});
