import BoundedText from '../../../engine/text-display/BoundedText';
import { LiveTextInk } from '../../../components/common/StreamInkText';
import { StreamCaret, StreamGlyph } from '../../../components/common/StreamGlyph';
import { renderTextWithCode } from '../../../engine/markdown';
import { useLocale } from '../../../i18n/LocaleContext';
import { CompactedHistory } from '../CompactedHistory';
import { splitMeetingCompactions } from './meeting-compaction';
import type { MeetingChairMessage } from './meeting-client';
import type { ReplyPhase } from '../chat/reply-feedback';

export default function MeetingChairMessageItem({ message, index, busy, phase }: {
  message: MeetingChairMessage; index: number; busy: boolean; phase?: ReplyPhase;
}) {
  const { t } = useLocale();
  const parts = splitMeetingCompactions(message);
  return <>{parts.map((part, position) => <div key={part.boundary?.id ?? position} style={{ display: 'contents' }}>
    {part.boundary && <CompactedHistory content={part.boundary.summary} handoff
      motion={{ 'data-tw-message': `compact/${part.boundary.id}` }} />}
    {(part.message.content || part.message.reasoningContent || (!part.continued && busy)) &&
      <div className={`tw-meeting-msg tw-meeting-msg--${message.role}`}
        data-tw-message={part.message.content || part.message.reasoningContent ? `chair/${index}/${part.boundary?.id ?? position}` : undefined}
        data-tw-streaming={(busy && !part.continued) || undefined}
        data-chat-arrival-origin={message.role === 'user' ? 'right' : undefined}>
        {part.message.reasoningContent && <details className="tw-meeting-think" open={!part.message.content} data-tw-stream-part="reasoning">
          <summary className="tw-meeting-think__trigger">{t('tradewind.meeting.reasoning')}
            <StreamGlyph kind="reasoning" active={busy && !part.continued && phase === 'reasoning'} /></summary>
          <div className="tw-meeting-think__body"><LiveTextInk active={busy && !part.continued}>
            <BoundedText text={part.message.reasoningContent} followTail={busy && !part.continued} />
          </LiveTextInk></div>
        </details>}
        <span className="tw-meeting-msg__content" data-tw-stream-part={part.message.content ? 'answer' : undefined}>
          <LiveTextInk active={busy && !part.continued}>{renderTextWithCode(part.message.content, `chair-${index}-${position}`,
            message.role === 'assistant' ? <StreamCaret active={busy && !part.continued && phase === 'streaming'} /> : undefined)}</LiveTextInk>
        </span>
      </div>}
  </div>)}</>;
}
