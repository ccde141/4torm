import { useId, type CSSProperties, type ReactNode } from 'react';
import { useLocale } from '../../i18n/LocaleContext';
import type { SystemStatusDef } from '../../store/statuses';
import { agentActivityTone, statusKey } from './agent-card-view';
import type { AgentActivityKind } from './dashboard-activity';
import { AGENT_PROMPT_PROFILES, type AgentPromptProfile } from '../../../server/src/shared/agent-prompt-profile';

export type DashboardStyleFilter = 'all' | AgentPromptProfile;

const summaryStatusOrder = ['idle', 'running', 'waiting', 'offline', 'unknown'] as const;
const maxIndividualTicks = 16;

function DashboardFilterGroup({ label, className = '', children }: {
  label: string; className?: string; children: ReactNode;
}) {
  const labelId = useId();
  return <div className={`dashboard__filter-set${className ? ` ${className}` : ''}`}
    role="group" aria-labelledby={labelId}>
    <span className="dashboard__filter-label" id={labelId}>{label}</span>
    <div className="dashboard__filter-group">{children}</div>
  </div>;
}

export function DashboardStatusSummary({ activityKinds, totalSessions }: {
  activityKinds: readonly AgentActivityKind[];
  totalSessions: number;
}) {
  const { t } = useLocale();
  const counts = { idle: 0, running: 0, waiting: 0, offline: 0, unknown: 0 };
  for (const kind of activityKinds) counts[kind]++;
  const hasManyAgents = activityKinds.length > maxIndividualTicks;
  const activeKinds = summaryStatusOrder.filter(kind => counts[kind] > 0);

  return <div className="dashboard__info-bar">
    <div className="dashboard__info-item">
      <span className="dashboard__info-value">{activityKinds.length}</span>
      <span>{t('dashboard.agents')}</span>
    </div>
    <div className="dashboard__info-status dashboard__info-section">
      {activeKinds.length > 0 && <div className={hasManyAgents
        ? 'dashboard__info-meter dashboard__info-meter--scaled' : 'dashboard__info-meter'} aria-hidden="true">
        {activeKinds.flatMap(kind => Array.from({ length: hasManyAgents ? 1 : counts[kind] }, (_, index) =>
          <span key={`${kind}-${index}`} className="dashboard__info-tick"
            data-kind={kind} data-work-tone={agentActivityTone[kind]}
            style={hasManyAgents ? { flexGrow: counts[kind] } : undefined} />))}
      </div>}
      <div className="dashboard__info-states">
        {summaryStatusOrder.filter(kind => kind === 'idle' || counts[kind] > 0).map(kind => (
          <div key={kind} className="dashboard__info-item" data-work-tone={agentActivityTone[kind]}>
            <span className="dashboard__info-value">{counts[kind]}</span>
            <span>{t(statusKey(kind))}</span>
          </div>
        ))}
      </div>
    </div>
    <div className="dashboard__info-item dashboard__info-section">
      <span className="dashboard__info-value">{totalSessions}</span>
      <span>{t('dashboard.sessions')}</span>
    </div>
  </div>;
}

export function DashboardStatusFilters({ statuses, filter, onSelect }: {
  statuses: readonly SystemStatusDef[]; filter: string; onSelect: (filter: string) => void;
}) {
  const { t } = useLocale();
  const stateClass = (id: string) => `dashboard__filter-btn work-control${filter === id ? ' dashboard__filter-btn--active' : ''}`;
  return <DashboardFilterGroup label={t('dashboard.filter.statusGroup')}>
    <button type="button" value="all" className={stateClass('all')}
      aria-pressed={filter === 'all'} onClick={() => onSelect('all')}>
      {t('dashboard.all')}
    </button>
    {statuses.filter(opt => opt.id !== 'offline').map(opt => <button type="button" key={opt.id} value={opt.id}
      className={stateClass(opt.id)} aria-pressed={filter === opt.id}
      onClick={() => onSelect(opt.id)}
      style={{ '--dashboard-filter-lamp': opt.color } as CSSProperties}>
      <span className="dashboard__filter-dot" aria-hidden="true" />
      {t(opt.labelKey)}
    </button>)}
    {([{ id: 'waiting', key: 'dashboard.status.waiting', color: 'var(--work-attention-lamp)' },
      { id: 'unknown', key: 'dashboard.status.unknown', color: 'var(--work-error-lamp)' }] as const).map(opt => (
      <button type="button" key={opt.id} value={opt.id} className={stateClass(opt.id)}
        aria-pressed={filter === opt.id} onClick={() => onSelect(opt.id)}
        style={{ '--dashboard-filter-lamp': opt.color } as CSSProperties}>
        <span className="dashboard__filter-dot" aria-hidden="true" />{t(opt.key)}</button>
    ))}
  </DashboardFilterGroup>;
}

export function DashboardStyleFilters({ filter, onSelect }: {
  filter: DashboardStyleFilter; onSelect: (filter: DashboardStyleFilter) => void;
}) {
  const { t } = useLocale();
  return <DashboardFilterGroup label={t('config.promptProfile.short')} className="dashboard__style-filter">
    {(['all', ...AGENT_PROMPT_PROFILES] as const).map(profile => <button key={profile} type="button" value={profile}
      className={`dashboard__filter-btn work-control${filter === profile ? ' dashboard__filter-btn--active' : ''}`}
      aria-pressed={filter === profile} onClick={() => onSelect(profile)}>
      {t(`config.promptProfile.${profile}`)}
    </button>)}
  </DashboardFilterGroup>;
}
