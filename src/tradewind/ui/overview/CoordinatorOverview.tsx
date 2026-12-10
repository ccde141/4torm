import { useCallback, useState } from 'react';
import { readFeatureCoordinatorSettings, type FeatureCoordinatorSettings } from '../../../api/delegation-settings';
import { ActionButton, GroupStatusIcon, StatusBadge } from '../../../components/common/ControlPrimitives';
import { useLocale } from '../../../i18n/LocaleContext';
import { readCoordinatorCalls } from './overview-client';
import { coordinatorActivity, statusTone, traceCandidate } from './overview-model';
import { useOverviewQuery } from './useOverviewQuery';
import { CoordinatorHelp } from './CoordinatorHelp';
import { CoordinatorModelDialog } from './CoordinatorModelDialog';
import { CoordinatorTrace } from './CoordinatorTrace';
import { OverviewFeedback } from './OverviewFeedback';

async function readBinding(signal: AbortSignal) {
  const targets = await readFeatureCoordinatorSettings(signal);
  return targets.find(target => target.feature === 'tradewind') ?? null;
}

export function CoordinatorOverview() {
  const { t, locale } = useLocale();
  const [cursors, setCursors] = useState<string[]>([]);
  const [dialog, setDialog] = useState<{ type: 'model' } | { type: 'trace'; id: string }>();
  const [savedBinding, setSavedBinding] = useState<FeatureCoordinatorSettings>();
  const cursor = cursors.at(-1);
  const loadCalls = useCallback((signal: AbortSignal) => readCoordinatorCalls(signal, cursor), [cursor]);
  const calls = useOverviewQuery(cursor ?? '', loadCalls, cursor ? undefined : 8_000);
  const nextCursor = calls.data?.nextCursor;
  const settings = useOverviewQuery('model', readBinding);
  const binding = savedBinding ?? settings.data;
  const modelLabel = binding?.modelKey || t('tradewind.overview.inheritedModel');
  const counts = calls.data?.counts;
  const total = counts && counts.running + counts.pending + counts.delivered;
  const activity = coordinatorActivity(calls.error ? undefined : counts);
  const trace = traceCandidate(calls.data?.items ?? []);
  const traceId = calls.data?.activeCallId ?? trace?.id;
  const fallback = calls.data?.fallback ?? trace?.fallback;
  const fallbackMessage = calls.data?.fallbackMessage ?? trace?.fallbackMessage;
  const fallbackDetail = fallback ? t('tradewind.overview.modelFallback', {
    configuredModel: fallback.configuredModel, callerModelKey: fallback.callerModelKey,
  }) : fallbackMessage;
  const modelNotice = fallbackDetail || (binding?.availability === 'offline' && binding.modelKey
    ? t('tradewind.overview.modelOffline') : undefined);
  return <div className="tw-overview__top">
    <section className="tw-overview__coordinator work-tile" data-work-tone={activity.tone}
      aria-label={t('tradewind.overview.coordinator')}>
      <CoordinatorHelp />
      <button type="button" className="tw-overview__coordinator-card" disabled={!traceId}
        aria-haspopup={traceId ? 'dialog' : undefined}
        onClick={() => { if (traceId) setDialog({ type: 'trace', id: traceId }); }}>
        <span className="tw-overview__coordinator-identity">
          <GroupStatusIcon />
          <strong>{t('tradewind.overview.coordinator')}</strong>
        </span>
        <span className="tw-overview__coordinator-status">{t(activity.key)}</span>
        {(traceId || (counts && !calls.error)) && <span className="tw-overview__coordinator-link">
          {traceId ? t('tradewind.overview.openTrace') : t('tradewind.overview.noTrace')}
          {traceId && <span aria-hidden="true">↗</span>}
        </span>}
      </button>
      <dl className="tw-overview__counts">
        <div><dt>{t('tradewind.overview.runningCount')}</dt><dd>{counts?.running ?? '—'}</dd></div>
        <div><dt>{t('tradewind.overview.pendingCount')}</dt><dd>{counts?.pending ?? '—'}</dd></div>
        <div><dt>{t('tradewind.overview.deliveredCount')}</dt><dd>{counts?.delivered ?? '—'}</dd></div>
      </dl>
      {modelNotice && <details className="tw-overview__fallback">
        <summary>{t(fallbackDetail ? 'tradewind.overview.modelFallbackShort' : 'tradewind.overview.modelUnavailable')}
          <span aria-hidden="true">›</span>
        </summary>
        <p>{modelNotice}</p>
      </details>}
      <footer className="tw-overview__coordinator-footer">
        {binding ? <button type="button" className="tw-overview__coordinator-settings"
          aria-label={t('tradewind.overview.modelSetting')} aria-haspopup="dialog"
          onClick={() => setDialog({ type: 'model' })}>
          <span>{t('page.settings.title')}</span>
          <span className="tw-overview__coordinator-model" title={modelLabel}>{modelLabel}</span>
          {binding.modelKey && <span>{t(binding.availability === 'offline'
            ? 'tradewind.overview.modelUnavailable' : 'tradewind.overview.modelConfigured')}</span>}
        </button> : <>
          <OverviewFeedback {...settings} />
          {settings.data === null && <p className="tw-overview__muted">{t('tradewind.overview.noModelSetting')}</p>}
        </>}
      </footer>
    </section>
    <section className="tw-overview__panel tw-overview__recent glass-panel-backing" aria-label={t('tradewind.overview.recentCalls')}>
      <header className="tw-overview__section-heading">
        <h2>{t('tradewind.overview.recentCalls')}</h2>
        {total !== undefined && <small>{t('tradewind.overview.callCount', { count: total })}</small>}
      </header>
      <OverviewFeedback {...calls} />
      {calls.data?.items.length === 0 && <p className="tw-overview__muted">{t('tradewind.overview.callsEmpty')}</p>}
      <ul className="tw-overview__calls">
        {calls.data?.items.map(call => <li key={call.id}>
          <button className="tw-overview__call" type="button" aria-haspopup="dialog"
            onClick={() => setDialog({ type: 'trace', id: call.id })}>
            <span className="tw-overview__call-subject">
              <strong data-workspace-caption>{call.objective}</strong>
              {(call.sourceTitle || call.sourceSessionId) && <small>{t('tradewind.overview.source',
                { title: call.sourceTitle || call.sourceSessionId || '' })}</small>}
            </span>
            <span className="tw-overview__call-meta">
              <StatusBadge tone={statusTone(call.state)}>{t(`tradewind.overview.status.${call.state}`)}</StatusBadge>
              <time dateTime={call.updatedAt}>{new Date(call.updatedAt).toLocaleString(locale)}</time>
            </span>
            <span className="tw-overview__record-arrow" aria-hidden="true">→</span>
          </button>
        </li>)}
      </ul>
      {(cursor || nextCursor) && <nav className="tw-overview__pagination" aria-label={t('tradewind.overview.recentCalls')}>
        <ActionButton compact disabled={!cursor} onClick={() => setCursors(current => current.slice(0, -1))}>
          {t('tradewind.overview.previous')}
        </ActionButton>
        <span>{t('tradewind.overview.page', { page: cursors.length + 1 })}</span>
        <ActionButton compact disabled={!nextCursor}
          onClick={() => { if (nextCursor) setCursors(current => [...current, nextCursor]); }}>
          {t('tradewind.overview.next')}
        </ActionButton>
      </nav>}
    </section>
    {dialog?.type === 'trace' && <CoordinatorTrace key={dialog.id} id={dialog.id} onClose={() => setDialog(undefined)} />}
    {dialog?.type === 'model' && binding && <CoordinatorModelDialog binding={binding}
      onSaved={setSavedBinding} onClose={() => setDialog(undefined)} />}
  </div>;
}
