import type { TideRunState } from '../../api/tide';
import { StreamGlyph, type StreamGlyphKind } from '../../components/common/StreamGlyph';
import { useLocale } from '../../i18n/LocaleContext';
import { formatStreamSeconds, getToolTarget, selectStreamMicrocopy } from '../../lib/stream-feedback';
import { useStreamElapsed } from '../../lib/use-stream-elapsed';

const waitingFast = (['rounds', 'log', 'triggers', 'clock', 'hatch'] as const)
  .map(key => `tide.stream.wait.fast.${key}` as const);
const waitingSlow = (['changes', 'check', 'records', 'swells', 'gauge', 'ledger'] as const)
  .map(key => `tide.stream.wait.slow.${key}` as const);
const thinking = (['signal', 'findings', 'alarms', 'noise', 'threshold', 'report'] as const)
  .map(key => `tide.stream.think.${key}` as const);
const writing = ['tide.stream.write.tide', 'tide.stream.write.watch'] as const;

export default function TideStreamFeedback({ run, state = 'running' }: {
  run?: TideRunState | null; state?: 'running' | 'queued' | 'waiting';
}) {
  const { t, locale } = useLocale();
  const activity = run?.status === 'running' ? run.activity : undefined;
  const phase = activity?.phase;
  const seed = activity ? `${run?.runId}:${activity.phase}:${activity.startedAt}` : run?.runId;
  const elapsed = useStreamElapsed(activity?.startedAt ?? (state === 'queued' ? run?.createdAt : run?.startedAt));
  const label = phase ? t(`tide.stream.phase.${phase}`)
    : t(state === 'running' ? 'tide.task.status.executing' : `tide.task.status.${state}`);
  const kind: StreamGlyphKind = phase === 'reasoning' || phase === 'streaming' ? phase
    : phase === 'tool-preparing' || phase === 'tool-exec' ? 'tool' : 'waiting';
  const copyKey = phase === 'waiting' ? selectStreamMicrocopy(elapsed, waitingFast, waitingSlow, seed)
    : phase === 'reasoning' ? selectStreamMicrocopy(elapsed, thinking, [], seed)
      : phase === 'streaming' ? selectStreamMicrocopy(elapsed, writing, [], seed) : undefined;
  const rotateCopy = phase === 'waiting' || phase === 'reasoning' || phase === 'streaming';
  const target = kind === 'tool' ? getToolTarget(activity?.targetInput) : undefined;
  const argumentChars = phase === 'tool-preparing' ? activity?.argumentChars : undefined;
  const fact = [label, argumentChars === undefined ? undefined : t('tide.stream.arguments', { count: argumentChars.toLocaleString(locale) }),
    elapsed === undefined ? undefined : formatStreamSeconds(elapsed)].filter(Boolean).join(' · ');
  return <div className="tide-stream-feedback stream-feedback stream-feedback--floating" data-state={state} aria-live="polite">
    <div className="stream-feedback__main">
      <StreamGlyph kind={kind} tool={activity?.tool} />
      {kind === 'tool' && activity?.tool && <code className="stream-feedback__tool" title={activity.tool}>{activity.tool}</code>}
      <span key={copyKey ?? label} className={rotateCopy ? 'stream-feedback__copy stream-feedback__copy--rotate' : 'stream-feedback__copy'}>
        {copyKey ? t(copyKey) : label}
      </span>
      {target && <span className="stream-feedback__target" title={target}>{target}</span>}
    </div>
    {(activity || elapsed !== undefined) && <span className="stream-feedback__fact" aria-live="off">{fact}</span>}
  </div>;
}
