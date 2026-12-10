import { memo, type KeyboardEvent, type RefObject } from 'react';
import BoundedText from '../../../engine/text-display/BoundedText';
import type { ChatMessage, ToolStep } from '../../../types';
import ToolCallMessage from './ToolCallMessage';
import TwToolActivityGroup from './TwToolActivityGroup';
import TwReasoningBlock from './TwReasoningBlock';
import DelegateCard from './DelegateCard';
import ContactCard from './ContactCard';
import { useLocale } from '../../../i18n/LocaleContext';
import type { MessageKey } from '../../../i18n/locale';
import type { ProviderUsage } from '../token-usage';
import { CompactionNotice } from '../../../components/common/CompactionNotice';
import { CompactionStatus } from '../../../components/common/CompactionStatus';
import type { CompactionActivity } from '../../../components/common/compaction-activity';
import { CompactedHistory } from '../CompactedHistory';
import { isCompactedHistory } from '../compaction-events';
import type { ToolMediaScope } from '../../../engine/tool-media';
import { formatCurrentInput, formatModelUsage, type CurrentInputEstimate, type ModelUsageProgress } from '../../../lib/model-usage';
import { NodeConversationDialog } from './NodeConversationDialog';
import { useTradewindMessageEntrance, type TradewindMessageMotion } from './useTradewindMessageEntrance';
import { LiveTextInk } from '../../../components/common/StreamInkText';
import { StreamCaret, StreamGlyph } from '../../../components/common/StreamGlyph';
import { projectNodeTurn } from './node-turn-display';
import { TradewindReplyStatus } from './TradewindReplyStatus';
import type { ReplyFeedback, ReplyPhase } from './reply-feedback';

export type AgentChatActivity = 'idle' | 'waiting' | 'reasoning' | 'responding'
  | 'preparing' | 'tool' | 'delegate' | 'contact' | 'failed';

interface Props {
  mediaScope?: ToolMediaScope;
  visible: boolean;
  sealed: boolean;
  paused: boolean;
  streaming: boolean;
  liveMessageId?: string | null;
  motionBaseline?: number;
  isEnvelopeRound: boolean;
  activity: AgentChatActivity;
  feedback?: ReplyFeedback;
  nodeLabel: string;
  latestUsage?: ProviderUsage | null;
  modelUsage?: ModelUsageProgress;
  currentInput?: CurrentInputEstimate;
  compactionNotice?: string | null;
  compaction?: CompactionActivity;
  messages: ChatMessage[];
  error: string | null;
  draftSendState?: 'sending' | 'unknown';
  input: string;
  messagesContainerRef: RefObject<HTMLDivElement | null>;
  messagesEndRef: RefObject<HTMLDivElement | null>;
  onClose: () => void;
  onInput: (value: string) => void;
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  onSend: () => void;
  onStop: () => void;
  onPauseRound: () => void;
  onResumeRound: () => void;
  onStopWorkflow: () => void;
}

const activityLabelKeys: Record<AgentChatActivity, MessageKey> = {
  idle: 'tradewind.chat.activity.idle', waiting: 'tradewind.chat.activity.waiting',
  reasoning: 'tradewind.chat.activity.reasoning', responding: 'tradewind.chat.activity.responding',
  preparing: 'tradewind.chat.feedback.phase.preparing',
  tool: 'tradewind.chat.activity.tool', delegate: 'tradewind.chat.activity.delegate',
  contact: 'tradewind.chat.activity.contact', failed: 'tradewind.chat.activity.failed',
};
const activityBadgeKeys: Record<AgentChatActivity, MessageKey> = {
  idle: 'tradewind.chat.badge.idle', waiting: 'tradewind.chat.badge.waiting',
  reasoning: 'tradewind.chat.badge.reasoning', responding: 'tradewind.chat.badge.responding',
  preparing: 'tradewind.chat.badge.tool',
  tool: 'tradewind.chat.badge.tool', delegate: 'tradewind.chat.badge.delegate',
  contact: 'tradewind.chat.badge.contact', failed: 'tradewind.chat.badge.failed',
};

export default function AgentChatView(props: Props) {
  const { t, locale } = useLocale();
  const measured = formatCurrentInput(props.currentInput, locale, props.modelUsage)
    ?? formatModelUsage(props.modelUsage, locale, props.latestUsage ?? undefined);
  const { visible, sealed, paused, streaming, isEnvelopeRound, activity, nodeLabel,
    latestUsage, compactionNotice, compaction, messages, error, input, messagesContainerRef, messagesEndRef, onClose, onInput,
    onKeyDown, onSend, onStop, onPauseRound, onResumeRound, onStopWorkflow } = props;
  useTradewindMessageEntrance(messagesContainerRef, visible, props.motionBaseline ?? 0);
  const statusText = sealed ? t('tradewind.chat.sealedStatus')
    : paused ? t('tradewind.chat.pausedStatus') : t(activityLabelKeys[activity]);
  if (!visible) return null;
  const usageLabel = measured ? `${measured.label} tokens` : latestUsage
    ? t('tradewind.chat.recentInputTokens', { count: latestUsage.promptTokens.toLocaleString(locale) })
    : latestUsage === null ? t('tradewind.chat.recentInputUnknown') : undefined;
  return <NodeConversationDialog title={nodeLabel} onClose={onClose} actions={<>
    {usageLabel && <small className="tw-node-conversation__usage"
      title={measured?.title ?? t('tradewind.chat.recentInputTooltip')}>{usageLabel}</small>}
    <span className={`tw-chat-window__state tw-chat-window__state--${activity}${streaming ? ' tw-chat-window__state--active' : ''}`}>
      {sealed ? t('tradewind.chat.sealedBadge') : paused ? t('tradewind.chat.pausedBadge') : t(activityBadgeKeys[activity])}
    </span>
  </>}>
    <div className="tw-chat-window__messages" ref={messagesContainerRef} data-tw-conversation-motion>
      {messages.map(msg => {
        const live = streaming && (props.liveMessageId === undefined
          ? msg === messages[messages.length - 1] : msg.id === props.liveMessageId);
        return <AgentChatMessage key={msg.id} message={msg} mediaScope={props.mediaScope}
          isStreaming={live} phase={live ? props.feedback?.phase : undefined} />;
      })}
      {error && <div className="tw-chat-msg tw-chat-msg--error">{error}</div>}
      {props.draftSendState === 'unknown' && <div className="tw-chat-msg tw-chat-msg--error" role="status">
        {t('tradewind.chat.draftDeliveryUnconfirmed')}</div>}
      {compactionNotice && <CompactionNotice message={compactionNotice} />}
      <div ref={messagesEndRef} />
    </div>
    <CompactionStatus activity={compaction} />
    <TradewindReplyStatus label={statusText} feedback={streaming && !paused && !sealed ? props.feedback : undefined}
      className={`tw-chat-status stream-feedback--floating tw-chat-status--${activity}${streaming ? ' tw-chat-status--active' : ''}${paused ? ' tw-chat-status--paused' : ''}`} />
    <div className="tw-chat-window__input-area conversation-composer-surface">
      {sealed ? <div className="tw-chat-window__sealed">{t('tradewind.chat.sealedMessage')}</div> : (
        <div className="tw-chat-window__composer">
          <textarea className="tw-chat-window__input" value={input} onChange={event => {
            onInput(event.target.value);
            event.target.style.height = 'auto';
            event.target.style.height = `${Math.min(event.target.scrollHeight, 120)}px`;
          }} onKeyDown={onKeyDown} placeholder={t('tradewind.chat.placeholder')} aria-label={t('tradewind.chat.placeholder')}
            disabled={streaming || paused || compaction?.phase === 'running'} rows={1} />
          <AgentChatControls paused={paused} streaming={streaming} isEnvelopeRound={isEnvelopeRound}
            input={input} draftSendState={props.draftSendState}
            compaction={compaction} onSend={onSend} onStop={onStop} onPauseRound={onPauseRound}
            onResumeRound={onResumeRound} onStopWorkflow={onStopWorkflow} />
        </div>
      )}
    </div>
  </NodeConversationDialog>;
}

const AgentChatMessage = memo(function AgentChatMessage({ message, isStreaming, mediaScope, phase }: {
  message: ChatMessage; isStreaming: boolean; mediaScope?: ToolMediaScope; phase?: ReplyPhase;
}) {
  const { t } = useLocale();
  const motion: TradewindMessageMotion = { 'data-tw-message': message.id,
    'data-tw-streaming': message.toolCall ? message.toolCall.status === 'pending' || undefined : isStreaming || undefined };
  if (message.toolCall?.toolName === 'delegate') return <DelegateCard motion={motion} toolCall={message.toolCall as any} content={message.content} mediaScope={mediaScope} />;
  if (message.toolCall?.toolName === 'contact') return <ContactCard motion={motion} toolCall={message.toolCall} />;
  if (message.toolCall) return <ToolCallMessage motion={motion} toolCall={message.toolCall} mediaScope={mediaScope} />;
  if (message.role === 'system' && isCompactedHistory(message.content)) return <CompactedHistory content={message.content}
    handoff={message.type === 'compact-marker'} motion={motion} />;
  if (message.role === 'system') return <div className="tw-chat-msg tw-chat-msg--system" {...motion}><BoundedText text={message.content} /></div>;
  if (message.role === 'user') return <div className="tw-chat-row tw-chat-row--user" {...motion} data-chat-arrival-origin="right">
    <div className="tw-chat-avatar tw-chat-avatar--user">{t('tradewind.chat.you')}</div><div className="tw-chat-bubble"><BoundedText text={message.content} /></div>
  </div>;
  const toolSteps = message.toolSteps || [];
  const parts = projectNodeTurn(message);
  const waiting = phase === 'waiting' && !message.content.trim() && !message.reasoningContent && !toolSteps.length;
  const ready = !!(message.content.trim() || message.reasoningContent || toolSteps.length);
  return <div className="tw-chat-row tw-chat-row--assistant tw-node-conversation__message"
    {...motion} data-tw-message={ready ? message.id : undefined}>
    <div className="tw-chat-avatar tw-chat-avatar--assistant">AI</div>
    <div className="tw-node-conversation__turn">
      {message.reasoningContent && <TwReasoningBlock content={message.reasoningContent} streaming={phase === 'reasoning'} />}
      {parts.map((part, index) => {
        if (part.kind === 'work') return <TwToolActivityGroup key={part.key} part={part.key} items={part.items}
          renderItem={(item, index) => item.kind === 'note'
            ? <div key={`note/${index}`} className="tw-node-conversation__work-note"><BoundedText text={item.content} /></div>
            : <NodeToolStep key={`tool/${item.index}`} index={item.index} step={item.step} mediaScope={mediaScope} />} />;
        if (part.kind === 'question') return <NodeQuestionCard key={part.key} part={part.key}
          question={part.question} step={part.step} />;
        const liveTail = isStreaming && index === parts.length - 1;
        return <div key={part.key} className="tw-chat-bubble"
          data-tw-stream-part={part.key === 'answer/0' ? 'answer' : part.key}>
          <LiveTextInk active={isStreaming}><BoundedText text={part.content}
            id={`${message.id}-${part.key}`} followTail={liveTail}
            tail={<StreamCaret active={liveTail && phase === 'streaming'} />} /></LiveTextInk>
        </div>;
      })}
      {waiting && <div className="tw-chat-bubble tw-chat-bubble--waiting"><StreamGlyph kind="waiting" />{t('tradewind.chat.waitingModel')}</div>}
    </div>
  </div>;
});

function NodeToolStep({ step, index, mediaScope }: { step: ToolStep; index: number; mediaScope?: ToolMediaScope }) {
  return <ToolCallMessage motion={{ 'data-tw-stream-part': `tool/${index}` }} toolCall={{
    toolName: step.tool, params: step.args, result: step.result, toolImages: step.toolImages,
    status: step.status === 'done' ? 'success' : step.status === 'error' ? 'error' : 'pending', diff: step.diff,
  }} mediaScope={mediaScope} />;
}

function NodeQuestionCard({ question, step, part }: { question: string; step: ToolStep; part: string }) {
  const { t } = useLocale();
  const options = Array.isArray(step.args.options)
    ? step.args.options.filter((option): option is string => typeof option === 'string' && !!option.trim()) : [];
  return <div className="tw-chat-bubble tw-node-question" data-tw-stream-part={part}>
    <span className="tw-node-question__label">{t('tradewind.chat.question')}</span>
    <BoundedText text={question} />
    {options.length > 0 && <ul className="tw-node-question__options">
      {options.map((option, index) => <li key={index}>{option}</li>)}
    </ul>}
    {step.result && <div className="tw-node-question__result"><BoundedText text={step.result} /></div>}
  </div>;
}

function AgentChatControls({ paused, streaming, isEnvelopeRound, input, draftSendState, compaction, onSend, onStop,
  onPauseRound, onResumeRound, onStopWorkflow }: Pick<Props, 'paused' | 'streaming' | 'isEnvelopeRound' |
    'input' | 'draftSendState' | 'compaction' | 'onSend' | 'onStop' | 'onPauseRound' | 'onResumeRound' | 'onStopWorkflow'>) {
  const { t } = useLocale();
  if (paused) return <>
    <button className="tw-chat-window__resume work-control" onClick={onResumeRound}>{t('tradewind.chat.resume')}</button>
    <button className="tw-chat-window__stop tw-chat-window__stop--wide work-control" onClick={onStopWorkflow}>{t('tradewind.chat.stopWorkflow')}</button>
  </>;
  if (streaming && isEnvelopeRound) return <>
    <button className="tw-chat-window__pause work-control" onClick={onPauseRound}>{t('tradewind.chat.pause')}</button>
    <button className="tw-chat-window__stop tw-chat-window__stop--wide work-control" onClick={onStopWorkflow}>{t('tradewind.chat.stopWorkflow')}</button>
  </>;
  if (streaming) return <button className="tw-chat-window__stop work-control" onClick={onStop} aria-label={t('tradewind.chat.stopGeneration')}>■</button>;
  return <button className="tw-chat-window__send work-control" onClick={onSend}
    disabled={!input.trim() || draftSendState === 'sending' || compaction?.phase === 'running'}
    aria-label={t('tradewind.chat.sendMessage')}>➤</button>;
}
