import { StreamGlyph } from '../../../components/common/StreamGlyph';
import { useLocale } from '../../../i18n/LocaleContext';
import { formatStreamSeconds, getToolTarget, selectStreamMicrocopy } from '../../../lib/stream-feedback';
import { useStreamElapsed } from '../../../lib/use-stream-elapsed';
import type { ConvectionStreamState } from './convection-stream-feedback';

const waitNow = [
  'convection.stream.fast1', 'convection.stream.fast2', 'convection.stream.fast3', 'convection.stream.fast4',
  'convection.stream.fast5', 'convection.stream.fast6', 'convection.stream.fast7',
] as const;
const waitLong = [
  'convection.stream.slow1', 'convection.stream.slow2', 'convection.stream.slow3', 'convection.stream.slow4',
  'convection.stream.slow5', 'convection.stream.slow6', 'convection.stream.slow7',
] as const;
const reasoning = [
  'convection.stream.reason1', 'convection.stream.reason2', 'convection.stream.reason3', 'convection.stream.reason4',
  'convection.stream.reason5', 'convection.stream.reason6', 'convection.stream.reason7',
] as const;
const writing = ['convection.stream.writing1', 'convection.stream.writing2'] as const;

export default function ConvectionStreamFeedback({ status, floating = false }: {
  status: ConvectionStreamState; floating?: boolean;
}) {
  const { t } = useLocale();
  const measured = useStreamElapsed(status.startedAt);
  const elapsed = measured ?? (status.elapsed === undefined ? undefined : Math.floor(status.elapsed / 1000));
  const phase = status.phase;
  const isTool = phase === 'tool-preparing' || phase === 'tool-exec';
  const kind = isTool ? 'tool' : phase === 'reasoning' ? 'reasoning' : phase === 'model-output' ? 'streaming' : 'waiting';
  const turnSeed = status.copySeed ?? status.startedAt;
  const seed = turnSeed === undefined ? undefined : `${turnSeed}:${phase}:${status.copyPhaseVisits?.[phase] ?? 1}`;
  const key = phase === 'llm-waiting' ? selectStreamMicrocopy(elapsed, waitNow, waitLong, seed) ?? waitNow[0]
    : phase === 'reasoning' ? selectStreamMicrocopy(elapsed, reasoning, [], seed) ?? reasoning[0]
    : phase === 'model-output' ? selectStreamMicrocopy(elapsed, writing, [], seed) ?? writing[0]
    : phase === 'tool-preparing' ? 'convection.stream.preparing' : 'convection.stream.executing';
  const label = t(key);
  const fact = [
    phase === 'llm-waiting' ? t('convection.stream.prefill')
      : phase === 'reasoning' ? t('chat.reasoning.active') : undefined,
    elapsed === undefined ? undefined : formatStreamSeconds(elapsed),
    isTool && typeof status.argumentChars === 'number' ? t('convection.stream.argumentChars', { count: status.argumentChars }) : undefined,
  ].filter(Boolean).join(' · ');
  const target = isTool ? getToolTarget(status.args) : undefined;
  return <div className={`conv__waiting-hint stream-feedback${floating ? ' stream-feedback--floating' : ''}`}>
    <span className="stream-feedback__main" role="status">
      <span className="thinking-card__tool-spinner" aria-hidden="true">
        <StreamGlyph kind={kind} tool={status.tool} />
      </span>
      {isTool && status.tool && <code className="stream-feedback__tool" title={status.tool}>{status.tool}</code>}
      <span className={isTool ? 'stream-feedback__copy' : 'stream-feedback__copy stream-feedback__copy--rotate'}
        key={key}>{label}</span>
      {target && <span className="stream-feedback__target" title={target}>{target}</span>}
    </span>
    {fact && <span className="conv__waiting-elapsed stream-feedback__fact" aria-live="off">{fact}</span>}
  </div>;
}
