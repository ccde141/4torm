import { useState } from 'react';
import { StreamGlyph } from '../../../components/common/StreamGlyph';
import { useLocale } from '../../../i18n/LocaleContext';
import { cycloneSeatChatZh } from '../../../i18n/cyclone-seat-chat-messages';
import { formatStreamSeconds, selectStreamMicrocopy } from '../../../lib/stream-feedback';
import { useStreamElapsed } from '../../../lib/use-stream-elapsed';
import type { CycloneStreamState } from './cyclone-stream-feedback';

const messageKeys = Object.keys(cycloneSeatChatZh) as (keyof typeof cycloneSeatChatZh)[];
const waitNow = messageKeys.filter(key => key.startsWith('cyclone.stream.fast.'));
const waitLong = messageKeys.filter(key => key.startsWith('cyclone.stream.slow.'));
const reasoning = messageKeys.filter(key => key.startsWith('cyclone.stream.reasoning.'));
const writing = messageKeys.filter(key => key.startsWith('cyclone.stream.writing.'));

function CyclonePhaseCopy({ phase, elapsed, seed, sampled }: {
  phase: 'llm-waiting' | 'reasoning' | 'model-output';
  elapsed?: number;
  seed?: string;
  sampled: boolean;
}) {
  const { t } = useLocale();
  // Dispatch snapshots can identify an active phase without supplying its elapsed time.
  // In that case time the decorative text only from when this phase first rendered.
  const [observedAt] = useState(Date.now);
  const observedElapsed = useStreamElapsed(sampled && elapsed === undefined ? observedAt : undefined);
  const copyElapsed = elapsed ?? observedElapsed;
  const copySeed = sampled ? `${seed}:${observedAt}` : seed;
  const key = phase === 'llm-waiting' ? selectStreamMicrocopy(copyElapsed, waitNow, waitLong, copySeed)
    : selectStreamMicrocopy(copyElapsed, phase === 'reasoning' ? reasoning : writing, [], copySeed);
  return <span key={key} className="stream-feedback__copy stream-feedback__copy--rotate">{key && t(key)}</span>;
}

export default function CycloneStreamFeedback({ status, label, target: suppliedTarget, className, floating }: {
  status?: CycloneStreamState;
  label?: string;
  target?: string;
  className?: string;
  floating?: boolean;
}) {
  const { t } = useLocale();
  const elapsed = useStreamElapsed(status?.startedAt) ?? status?.elapsedSeconds;
  if (!status && !label) return null;

  const phase = status?.phase;
  const turnSeed = status?.copySeed ?? status?.startedAt;
  const seed = status && turnSeed !== undefined ? `${turnSeed}:${status.phase}:${status.copyPhaseVisits?.[status.phase] ?? 1}` : undefined;
  const sampled = status?.startedAt === undefined && status?.copyPhaseVisits === undefined && status?.copySeed !== undefined;
  const isTool = phase === 'tool-preparing' || phase === 'tool-exec';
  const kind = isTool ? 'tool' : phase === 'reasoning' ? 'reasoning' : phase === 'model-output' ? 'streaming' : 'waiting';
  const key = phase === 'waiting-agent' ? 'cyclone.dispatch.waitingAgent'
    : phase === 'tool-preparing' ? 'cyclone.stream.preparing'
    : phase === 'tool-exec' ? 'cyclone.stream.executing' : undefined;
  const copy = key ? t(key) : label;
  const fact = [
    phase === 'llm-waiting' ? t('cyclone.stream.prefill')
      : phase === 'reasoning' ? t('chat.reasoning.active')
      : phase === 'model-output' ? t('cyclone.dispatch.modelOutput', { elapsed: '' }) : undefined,
    elapsed === undefined ? undefined : formatStreamSeconds(elapsed),
    isTool && typeof status?.argumentChars === 'number' ? t('cyclone.stream.argumentChars', { count: status.argumentChars }) : undefined,
  ].filter(Boolean).join(' · ');
  const target = suppliedTarget ?? (isTool ? status?.target : undefined);
  const rootClass = [status ? 'cyclone-stream-feedback' : 'chat__execution-status', 'stream-feedback',
    floating && 'stream-feedback--floating', className].filter(Boolean).join(' ');
  return <div className={rootClass}>
    <span className="stream-feedback__main" role="status">
      {status ? <span className="thinking-card__tool-spinner" aria-hidden="true"><StreamGlyph kind={kind} tool={status.tool} /></span>
        : <StreamGlyph kind="waiting" />}
      {isTool && status?.tool && <code className="stream-feedback__tool" title={status.tool}>{status.tool}</code>}
      {phase === 'llm-waiting' || phase === 'reasoning' || phase === 'model-output'
        ? <CyclonePhaseCopy key={seed ?? phase} phase={phase} elapsed={elapsed} seed={seed} sampled={sampled} />
        : <span className="stream-feedback__copy">{copy}</span>}
      {target && <span className="stream-feedback__target" title={target}>{target}</span>}
    </span>
    {fact && <span className="stream-feedback__fact" aria-live="off">{fact}</span>}
  </div>;
}
