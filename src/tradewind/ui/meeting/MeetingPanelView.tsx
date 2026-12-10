import { CloseIcon } from '../CloseIcon';
import type { KeyboardEventHandler, RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { MeetingChairMessage, MeetingMessage, MeetingStatus } from './meeting-client';
import { MeetingMessageItem } from './MeetingMessageItem';
import MeetingChairMessageItem from './MeetingChairMessageItem';
import { useLocale } from '../../../i18n/LocaleContext';
import type { ProviderUsage } from '../token-usage';
import { CompactionNotice } from '../../../components/common/CompactionNotice';
import { CompactionStatus } from '../../../components/common/CompactionStatus';
import type { CompactionActivity } from '../../../components/common/compaction-activity';
import { CompactedHistory } from '../CompactedHistory';
import { isCompactedHistory } from '../compaction-events';
import type { ToolMediaScope } from '../../../engine/tool-media';
import { type CurrentInputEstimate, type ModelUsageProgress } from '../../../lib/model-usage';
import { formatMeetingCurrentInput } from './meeting-input-usage';
import { useTradewindMessageEntrance } from '../chat/useTradewindMessageEntrance';
import { TradewindReplyStatus } from '../chat/TradewindReplyStatus';
import { StreamGlyph } from '../../../components/common/StreamGlyph';
import type { ReplyFeedback } from '../chat/reply-feedback';
import ComposerDraftLabel from '../../../components/common/ComposerDraftLabel';

export type MeetingView = 'public' | 'chair';

interface MeetingPanelViewProps {
  mediaScope?: ToolMediaScope;
  nodeLabel: string;
  visible: boolean;
  motionBaseline?: number;
  chairStreamActive?: boolean;
  activeView: MeetingView;
  setActiveView: (view: MeetingView) => void;
  status: MeetingStatus | null;
  latestUsage?: ProviderUsage | null;
  modelUsage?: ModelUsageProgress;
  inputModelUsage?: ModelUsageProgress;
  currentInput?: { public?: CurrentInputEstimate; chair?: CurrentInputEstimate };
  publicMsgs: MeetingMessage[];
  chairMsgs: MeetingChairMessage[];
  publicInput: string;
  chairInput: string;
  setPublicInput: (value: string) => void;
  setChairInput: (value: string) => void;
  busy: boolean;
  chairBusy: boolean;
  chairHistoryRequest?: boolean;
  error: string | null;
  draftSendState?: 'sending' | 'unknown';
  compactionNotice?: string | null;
  compactions?: Partial<Record<MeetingView, CompactionActivity>>;
  isOpening: boolean;
  isEnded: boolean;
  publicStateLabel: string;
  chairStateLabel: string;
  publicReply?: ReplyFeedback;
  chairReply?: ReplyFeedback;
  publicEndRef: RefObject<HTMLDivElement | null>;
  chairEndRef: RefObject<HTMLDivElement | null>;
  publicContainerRef: RefObject<HTMLDivElement | null>;
  chairContainerRef: RefObject<HTMLDivElement | null>;
  onClose: () => void;
  onEndMeeting: () => void;
  onJoin: (nodeId: string) => void;
  onLeave: (nodeId: string) => void;
  onMoveUp: (index: number) => void;
  onMoveDown: (index: number) => void;
  onSendPublic: () => void;
  onSendChair: () => void;
  onAbortRound: () => void;
  onAbortChair?: () => void;
  onPublicKeyDown: KeyboardEventHandler<HTMLTextAreaElement>;
  onChairKeyDown: KeyboardEventHandler<HTMLTextAreaElement>;
}

export default function MeetingPanelView(props: MeetingPanelViewProps) {
  const { t, locale } = useLocale();
  const measured = formatMeetingCurrentInput(props.currentInput?.[props.activeView], locale, props.activeView,
    props.inputModelUsage, props.modelUsage);
  const {
    nodeLabel, visible, activeView, setActiveView, status, latestUsage, publicMsgs, chairMsgs,
    publicInput, chairInput, setPublicInput, setChairInput, busy, chairBusy, error,
    isOpening, isEnded, publicStateLabel, chairStateLabel, publicEndRef, chairEndRef,
    publicContainerRef, chairContainerRef, onClose, onEndMeeting, onJoin, onLeave,
    onMoveUp, onMoveDown, onSendPublic, onSendChair, onAbortRound,
    onPublicKeyDown, onChairKeyDown,
  } = props;
  useTradewindMessageEntrance(publicContainerRef, visible && activeView === 'public', props.motionBaseline ?? 0);
  useTradewindMessageEntrance(chairContainerRef, visible && activeView === 'chair', props.motionBaseline ?? 0);

  return createPortal(
    <div className="tw-meeting-overlay tw-meeting-overlay--glass" style={{ display: visible ? undefined : 'none' }}>
      <div className="tw-meeting-backdrop" aria-hidden="true" />
      <div className="tw-meeting-panel" role="dialog" aria-modal="true" aria-label={t('tradewind.meeting.dialogLabel', { name: nodeLabel })}>
        <div className="tw-meeting-panel__header">
          <div className="tw-meeting-panel__identity">
            <h2 className="tw-meeting-panel__title" title={nodeLabel}>{nodeLabel}{isEnded && t('tradewind.meeting.endedSuffix')}</h2>
            {measured ? <small className="tw-meeting-panel__eyebrow" title={measured.title}>{measured.label} tokens</small>
              : latestUsage !== undefined && <small className="tw-meeting-panel__eyebrow"
              title={t('tradewind.meeting.recentInputTooltip')}>{latestUsage
              ? t('tradewind.meeting.recentInputTokens', { count: latestUsage.promptTokens.toLocaleString() })
              : t('tradewind.meeting.recentInputUnknown')}</small>}
          </div>
          <span className={`tw-meeting-panel__header-state${busy ? ' tw-meeting-panel__header-state--active' : ''}`}>
            {publicStateLabel}
          </span>
          <div className="tw-meeting-panel__actions">
            {!isEnded && (
              <button className="tw-meeting-panel__end-btn" onClick={onEndMeeting} disabled={busy || isOpening}>{t('tradewind.meeting.end')}</button>
            )}
            <button type="button" className="tw-close-control tw-meeting-panel__close" onClick={onClose} aria-label={t('tradewind.meeting.close')}><CloseIcon /></button>
          </div>
        </div>
        {error && <div className="tw-meeting-panel__error">{error}</div>}
        {props.draftSendState === 'unknown' && <div className="tw-meeting-panel__error" role="status">
          {t('tradewind.chat.draftDeliveryUnconfirmed')}</div>}
        {props.compactionNotice && <CompactionNotice message={props.compactionNotice} />}
        {isOpening && <div className="tw-meeting-panel__opening-banner">{t('tradewind.meeting.openingBanner')}</div>}
        {isEnded && <div className="tw-meeting-panel__opening-banner">{t('tradewind.meeting.endedBanner')}</div>}
        <div className="tw-meeting-panel__body">
          <aside className="tw-meeting-panel__rail" aria-label={t('tradewind.meeting.sessions')}>
            <span className="tw-meeting-panel__rail-label">{t('tradewind.meeting.sessions')}</span>
            <button className={`tw-meeting-panel__nav-item${activeView === 'public' ? ' tw-meeting-panel__nav-item--active' : ''}`} onClick={() => setActiveView('public')} aria-pressed={activeView === 'public'}>
              <span className="tw-meeting-panel__nav-icon" aria-hidden="true">#</span>
              <span className="tw-meeting-panel__nav-copy">
                <strong>{t('tradewind.meeting.publicTitle')}</strong>
                {publicInput.trim() && <ComposerDraftLabel />}
                <small>{publicStateLabel}</small>
              </span>
              {busy && <MeetingRailGlyph feedback={props.publicReply} />}
            </button>
            <button className={`tw-meeting-panel__nav-item${activeView === 'chair' ? ' tw-meeting-panel__nav-item--active' : ''}`} onClick={() => setActiveView('chair')} aria-pressed={activeView === 'chair'}>
              <span className="tw-meeting-panel__nav-icon" aria-hidden="true">{t('tradewind.meeting.chairIcon')}</span>
              <span className="tw-meeting-panel__nav-copy">
                <strong>{t('tradewind.meeting.chairTitle')}</strong>
                {chairInput.trim() && <ComposerDraftLabel />}
                <small>{chairStateLabel}</small>
              </span>
              {chairBusy && <MeetingRailGlyph feedback={props.chairReply} />}
            </button>
            <div className="tw-meeting-panel__rail-spacer" />
            <span className="tw-meeting-panel__rail-foot">{t('tradewind.meeting.chairReviewHint')}</span>
          </aside>
          <div className="tw-meeting-panel__workspace">
            <section className="tw-meeting-panel__conversation tw-meeting-panel__conversation--public" hidden={activeView !== 'public'} aria-hidden={activeView !== 'public'}>
              <div className="tw-meeting-panel__conversation-head"><div><span className="tw-meeting-panel__section-title">{t('tradewind.meeting.publicTitle')}</span><small>{t('tradewind.meeting.publicSubtitle')}</small></div></div>
              {status && (
                <div className="tw-meeting-panel__participants">
                  <div className="tw-meeting-panel__participant-list">
                    {status.participants.map((participant, index) => (
                      <div key={participant.nodeId} className="tw-meeting-panel__participant">
                        <button className="tw-meeting-panel__participant-move" onClick={() => onMoveUp(index)} disabled={index === 0}>↑</button>
                        <button className="tw-meeting-panel__participant-move" onClick={() => onMoveDown(index)} disabled={index === status.participants.length - 1}>↓</button>
                        <span className="tw-meeting-panel__participant-name">{participant.label}</span>
                        <button className="tw-meeting-panel__participant-remove" onClick={() => onLeave(participant.nodeId)}>×</button>
                      </div>
                    ))}
                  </div>
                  <select className="tw-meeting-panel__participant-add" value="" onChange={(event) => { if (event.target.value) onJoin(event.target.value); }}>
                    <option value="">{t('tradewind.meeting.join')}</option>
                    {(status.configuredParticipants || []).filter(candidate => !status.participants.some(participant => participant.nodeId === candidate.nodeId)).map(candidate => (
                      <option key={candidate.nodeId} value={candidate.nodeId}>{candidate.label}</option>
                    ))}
                  </select>
                </div>
              )}
              <div className="tw-meeting-panel__messages" ref={publicContainerRef} data-tw-conversation-motion>
                {publicMsgs.map((message, index) => <MeetingMessageItem key={index} msg={message} motionId={`public/${index}`}
                  mediaScope={props.mediaScope} phase={message.streaming ? props.publicReply?.phase : undefined} />)}
                <div ref={publicEndRef} />
              </div>
              <CompactionStatus activity={props.compactions?.public} />
              <TradewindReplyStatus label={publicStateLabel} feedback={props.publicReply}
                className={`tw-meeting-panel__status stream-feedback--floating${busy ? ' tw-meeting-panel__status--active' : ''}`} />
              <div className="tw-meeting-panel__input-area conversation-composer-surface"><div className="tw-meeting-panel__composer">
                <textarea className="tw-meeting-panel__input" value={publicInput} onChange={(event) => setPublicInput(event.target.value)} onKeyDown={onPublicKeyDown} placeholder={isEnded ? t('tradewind.meeting.endedPlaceholder') : isOpening ? t('tradewind.meeting.openingPlaceholder') : t('tradewind.meeting.publicPlaceholder')} disabled={busy || isOpening || isEnded} rows={1} />
                {busy ? (
                  <button className="tw-meeting-panel__stop" onClick={onAbortRound} aria-label={t('tradewind.meeting.stopRound')}>■</button>
                ) : (
                  <button className="tw-meeting-panel__send" onClick={onSendPublic}
                    disabled={isOpening || isEnded || !publicInput.trim() || props.draftSendState === 'sending'}>{t('tradewind.meeting.send')}</button>
                )}
              </div></div>
            </section>
            <section className="tw-meeting-panel__conversation tw-meeting-panel__conversation--chair" hidden={activeView !== 'chair'} aria-hidden={activeView !== 'chair'}>
              <div className="tw-meeting-panel__conversation-head"><div><span className="tw-meeting-panel__section-title">{t('tradewind.meeting.chairTitle')}</span><small>{t('tradewind.meeting.chairSubtitle')}</small></div></div>
              <div className="tw-meeting-panel__messages" ref={chairContainerRef} data-tw-conversation-motion>
                {chairMsgs.filter(message => message.role !== 'system' || isCompactedHistory(message.content)).map((message, index) => message.role === 'system' && isCompactedHistory(message.content)
                  ? <CompactedHistory key={index} content={message.content} handoff={!!message.compactionId}
                    motion={{ 'data-tw-message': message.compactionId ? `compact/${message.compactionId}` : `chair/${index}` }} />
                  : <MeetingChairMessageItem key={index} message={message} index={index}
                    phase={message === chairMsgs.at(-1) ? props.chairReply?.phase : undefined}
                    busy={(chairBusy || !!props.chairStreamActive) && message.role === 'assistant' && message === chairMsgs.at(-1)} />)}
                <div ref={chairEndRef} />
              </div>
              <CompactionStatus activity={props.compactions?.chair} />
              <TradewindReplyStatus label={chairStateLabel} feedback={props.chairReply}
                className={`tw-meeting-panel__status stream-feedback--floating${chairBusy ? ' tw-meeting-panel__status--active' : ''}`} />
              <div className="tw-meeting-panel__input-area conversation-composer-surface"><div className="tw-meeting-panel__composer">
                <textarea className="tw-meeting-panel__input" value={chairInput} onChange={(event) => setChairInput(event.target.value)} onKeyDown={onChairKeyDown} placeholder={isOpening ? t('tradewind.meeting.openingPlaceholder') : t('tradewind.meeting.chairPlaceholder')} rows={1} disabled={isOpening || chairBusy} />
                {props.chairHistoryRequest
                  ? <button className="tw-meeting-panel__stop" onClick={props.onAbortChair} aria-label={t('tradewind.meeting.stopRound')}>■</button>
                  : <button className="tw-meeting-panel__send" onClick={onSendChair}
                    disabled={isOpening || chairBusy || !chairInput.trim() || props.draftSendState === 'sending'}>{t('tradewind.meeting.send')}</button>}
              </div></div>
            </section>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function MeetingRailGlyph({ feedback }: { feedback?: ReplyFeedback }) {
  const phase = feedback?.phase ?? 'waiting';
  return <span className="tw-meeting-panel__nav-glyph">
    <StreamGlyph kind={phase === 'tool-preparing' || phase === 'tool-exec' ? 'tool' : phase}
      tool={feedback?.tool} active={!!feedback} />
  </span>;
}
