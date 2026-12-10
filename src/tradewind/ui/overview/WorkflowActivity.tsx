import { ActionButton, StatusBadge } from '../../../components/common/ControlPrimitives';
import { useLocale } from '../../../i18n/LocaleContext';
import type { CollaborationProbeItem } from '../../../api/collaboration';
import type { WorkflowSidebarItem } from '../workspace/workspace-types';
import { OverviewFeedback } from './OverviewFeedback';
import { readOverviewRuns } from './overview-client';
import { projectWorkflowActivity, statusTone } from './overview-model';
import { useOverviewQuery } from './useOverviewQuery';

interface Props {
  probes: readonly CollaborationProbeItem[];
  workflows: readonly WorkflowSidebarItem[];
  observationError?: string | null;
  observationLoading?: boolean;
  onOpenRun(id: string, nodeId?: string): void;
  onOpenRecord(id: string, executionId: string): void;
}

export function WorkflowActivity({ probes, workflows, observationError, observationLoading, onOpenRun, onOpenRecord }: Props) {
  const { t, locale } = useLocale();
  const { live, attention, revision, names } = projectWorkflowActivity(probes, workflows);
  const history = useOverviewQuery('recent-runs', readOverviewRuns, 15_000, revision);
  const records = history.data?.items.filter(run => run.status !== 'running')
    .sort((a, b) => Date.parse(b.endTime ?? b.startTime) - Date.parse(a.endTime ?? a.startTime));
  const recordTime = new Intl.DateTimeFormat(locale, {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  return <section className="tw-overview__panel tw-overview__workflow glass-panel-backing">
    <header className="tw-overview__section-heading"><h2>{t('tradewind.overview.workflowActivity')}</h2></header>
    {observationError && <p className="tw-overview__notice" role="alert">{observationError}</p>}
    {observationLoading && <p className="tw-overview__muted" role="status">{t('common.loading')}</p>}
    <div className="tw-overview__monitor" aria-busy={observationLoading}>
      <section className="tw-overview__inset">
        <h3>{t('tradewind.overview.needsHuman')}</h3>
        {attention.length === 0 && !observationError && !observationLoading &&
          <p className="tw-overview__muted">{t('tradewind.overview.noHuman')}</p>}
        <ul className="tw-overview__list">{attention.map(({ item, workflowId, kind, nodeId, workflowName }) => <li key={item.operationId}>
          <div className="tw-overview__item tw-overview__item--attention">
            <div className="tw-overview__row-heading">
              <strong data-workspace-caption>{item.title}</strong>
              <StatusBadge tone="attention">{t(`tradewind.overview.${kind}`)}</StatusBadge>
            </div>
            <p className="tw-overview__muted">{workflowName}</p>
            {item.waitingReason && <p className="tw-overview__excerpt">{item.waitingReason}</p>}
            <ActionButton variant="portal" compact className="tw-overview__route"
              onClick={() => onOpenRun(workflowId, nodeId)}>{t('tradewind.overview.openRun')}</ActionButton>
          </div>
        </li>)}</ul>
      </section>
      <section className="tw-overview__inset">
        <h3>{t('tradewind.overview.activeRuns')}</h3>
        {live.length === 0 && !observationError && !observationLoading &&
          <p className="tw-overview__muted">{t('tradewind.overview.noActive')}</p>}
        <ul className="tw-overview__list">{live.map(item => <li key={item.operationId}>
          <div className="tw-overview__item tw-overview__item--running">
            <div className="tw-overview__row-heading">
              <strong data-workspace-caption>{item.workflowName}</strong>
              <StatusBadge tone={statusTone(item.status)}>{t(`tradewind.overview.status.${item.status}`)}</StatusBadge>
            </div>
            {item.updatedAt && <time className="tw-overview__muted"
              dateTime={item.updatedAt}>{new Date(item.updatedAt).toLocaleString(locale)}</time>}
            {item.waitingReason && <p className="tw-overview__excerpt">{item.waitingReason}</p>}
            <ActionButton variant="portal" compact className="tw-overview__route"
              onClick={() => onOpenRun(item.operationId)}>{t('tradewind.overview.openRun')}</ActionButton>
          </div>
        </li>)}</ul>
      </section>
    </div>
    <section className="tw-overview__archive">
      <h3>{t('tradewind.overview.recentRuns')}</h3>
      <OverviewFeedback {...history} />
      {records?.length === 0 && <p className="tw-overview__muted">{t('tradewind.overview.noRuns')}</p>}
      <ol className="tw-overview__record-list">{records?.map(run => {
        const name = names.get(run.workflowId) ?? run.workflowName ?? run.workflowId;
        const timestamp = run.endTime ?? run.startTime;
        const date = new Date(timestamp);
        return <li key={`${run.workflowId}:${run.executionId}`}>
          <button type="button" className="tw-overview__record-row work-control"
            onClick={() => onOpenRecord(run.workflowId, run.executionId)}>
            <span className="sr-only">{t('tradewind.overview.openRecord')} </span>
            <time dateTime={timestamp} title={date.toLocaleString(locale)}>{recordTime.format(date)}</time>
            <strong data-workspace-caption title={name}>{name}</strong>
            {run.mode && <span className="tw-overview__record-mode">{t(`tradewind.overview.${run.mode}`)}</span>}
            <span className="tw-overview__record-status">
              <StatusBadge tone={statusTone(run.status)}>{t(`tradewind.overview.status.${run.status}`)}</StatusBadge>
              {run.canResume && <span className="tw-overview__record-recoverable">{t('tradewind.overview.recoverable')}</span>}
            </span>
            <span className="tw-overview__record-arrow" aria-hidden="true">→</span>
          </button>
        </li>;
      })}</ol>
    </section>
  </section>;
}
