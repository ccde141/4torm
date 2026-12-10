import { StreamGlyph } from '../../../components/common/StreamGlyph';
import { useLocale } from '../../../i18n/LocaleContext';
import { formatStreamSeconds, selectStreamMicrocopy } from '../../../lib/stream-feedback';
import { useStreamElapsed } from '../../../lib/use-stream-elapsed';
import type { ReplyFeedback, ReplyPhase } from './reply-feedback';

const waitingFast = (['envelope', 'manifest', 'handoff', 'baton', 'wax', 'chute', 'parcel'] as const)
  .map(key => `tradewind.chat.feedback.waiting.fast.${key}` as const);
const waitingSlow = (['pages', 'inputs', 'risks', 'ledger', 'weight', 'packing', 'defects'] as const)
  .map(key => `tradewind.chat.feedback.waiting.slow.${key}` as const);
const reasoning = (['route', 'constraints', 'steps', 'fallbacks', 'valve', 'latch', 'hop'] as const)
  .map(key => `tradewind.chat.feedback.reasoning.${key}` as const);
const writing = (['handoff', 'label'] as const).map(key => `tradewind.chat.feedback.writing.${key}` as const);
const phaseLabels = {
  waiting: 'tradewind.chat.feedback.phase.waiting',
  reasoning: 'tradewind.chat.feedback.phase.reasoning',
  streaming: 'tradewind.chat.feedback.phase.streaming',
  'tool-preparing': 'tradewind.chat.feedback.phase.preparing',
  'tool-exec': 'tradewind.chat.feedback.phase.tool',
} as const satisfies Record<ReplyPhase, string>;

export function TradewindReplyStatus({ label, feedback, className }: {
  label: string; feedback?: ReplyFeedback; className: string;
}) {
  const { t } = useLocale();
  const seconds = useStreamElapsed(feedback?.startedAt);
  const phase = feedback?.phase;
  const phaseAnchor = feedback?.copySeed ?? feedback?.startedAt;
  const seed = phaseAnchor === undefined ? undefined : `${phase}:${phaseAnchor}`;
  const toolPhase = phase === 'tool-preparing' || phase === 'tool-exec';
  const phrase = phase === 'waiting' ? selectStreamMicrocopy(seconds, waitingFast, waitingSlow, seed)
    : phase === 'reasoning' ? selectStreamMicrocopy(seconds, reasoning, [], seed)
      : phase === 'streaming' ? selectStreamMicrocopy(seconds, writing, [], seed)
        : phase === 'tool-preparing' ? 'tradewind.chat.feedback.preparing'
          : phase === 'tool-exec' ? 'tradewind.chat.feedback.running' : undefined;
  const rotateCopy = (seconds ?? 0) >= 5 && (phase === 'waiting' || phase === 'reasoning' || phase === 'streaming');
  const target = toolPhase ? feedback?.target : undefined;
  const phaseText = phase ? t(phaseLabels[phase]) : undefined;
  const facts = phase ? [t(phaseLabels[phase]),
    ...(phase === 'tool-preparing' && feedback.argumentChars !== undefined
      ? [t('tradewind.chat.feedback.arguments', { count: feedback.argumentChars })] : []),
    ...(seconds !== undefined ? [formatStreamSeconds(seconds)] : []),
  ].join(' · ') : undefined;
  return <div className={`${className} stream-feedback`}>
    <span className="sr-only" role="status">{phaseText
      ? [phaseText, toolPhase ? feedback?.tool : undefined].filter(Boolean).join(' · ') : label}</span>
    <span className="stream-feedback__main">
      {phase && <StreamGlyph kind={toolPhase ? 'tool' : phase} tool={feedback?.tool} size={16} />}
      {toolPhase && feedback?.tool && <code className="stream-feedback__tool">{feedback.tool}</code>}
      <span className={`stream-feedback__copy${rotateCopy ? ' stream-feedback__copy--rotate' : ''}`}
        key={phrase}>{phrase ? t(phrase) : label}</span>
      {target && <span className="stream-feedback__target" title={target}>{target}</span>}
    </span>
    {facts && <span className="stream-feedback__fact" aria-live="off">{facts}</span>}
  </div>;
}
