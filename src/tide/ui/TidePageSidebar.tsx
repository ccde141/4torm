import type { TideEntities } from './use-tide-entities';
import { useLocale } from '../../i18n/LocaleContext';
import { PresenceItems } from '../../components/common/PresenceItems';
import { FilterPill } from '../../components/common/ControlPrimitives';
import TaskItem from './TideTaskItem';
import { formatRelative } from './tide-styles';
import { leftPanelStyle, sectionLabel } from './tide-page-styles';
import { isOptimisticTideRun } from './tide-runtime';
import TideIcon from './TideIcon';

interface Props {
  entities: TideEntities;
  manualRuns: Map<string, string | null>;
  onAgent: (agentId: string) => void;
  onTask: (taskId: string) => void;
  onCreate: () => void;
  onToggle: (taskId: string) => void;
  onDelete: (taskId: string) => Promise<void>;
  onRun: (taskId: string) => void;
  onAbortRun: (taskId: string, runId: string) => Promise<void>;
  onSession: (sessionId: string) => void;
}

export default function TidePageSidebar({ entities, manualRuns, onAgent, onTask, onCreate,
  onToggle, onDelete, onRun, onAbortRun, onSession }: Props) {
  const { t, locale } = useLocale();
  const selectedTaskId = entities.identity.selection?.kind === 'task'
    ? entities.identity.selection.taskId : null;
  const selectedSessionId = entities.identity.selection?.kind === 'session'
    ? entities.identity.selection.sessionId : null;
  return <div className="tide-workspace__sidebar glass-panel-backing glass-secondary-rail">
    <div style={leftPanelStyle}>
    <div data-workspace-caption style={sectionLabel}>{t('tide.page.agentFilter')}</div>
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: 'var(--space-4)' }}>
      {entities.agents.map(agent => (
        <FilterPill key={agent.id} active={entities.identity.agentId === agent.id} dot
          onClick={() => onAgent(agent.id)}>
          {agent.name}
        </FilterPill>
      ))}
    </div>
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
      <div data-workspace-caption style={{ ...sectionLabel, marginBottom: 0 }}>{t('tide.page.tasks', { count: entities.tasks.length })}</div>
      <button onClick={onCreate} className="icon-add-btn icon-add-btn--sm"
        title={t('tide.page.addTask')} aria-label={t('tide.page.addTask')}>+</button>
    </div>
    {entities.error && <div style={{ color: 'var(--work-error-lamp)', fontSize: 'var(--text-xs)', marginTop: 'var(--space-2)' }}>
      {entities.error}</div>}
    <div className="tide-workspace__tasks" style={{ flex: 1, overflowY: 'auto', marginTop: 'var(--space-3)' }}>
      <PresenceItems key={entities.identity.agentId ?? 'none'} items={entities.tasks}
        getKey={task => task.id} scope="tide-tasks" render={task => {
          const central = entities.probes.find(item => item.operationId === task.id);
          const detail = selectedTaskId === task.id ? entities.runState : null;
          const observed = detail && (entities.error || !central?.runId)
            ? { operationId: task.id, title: task.name, runId: detail.runId, status: detail.status } : central;
          const receipt = manualRuns.get(task.id);
          const probe = receipt && observed?.runId !== receipt
            ? { operationId: task.id, title: task.name, runId: receipt, status: 'queued' as const } : observed;
          const optimisticRun = isOptimisticTideRun(manualRuns, task.id);
          return <TaskItem task={task} expanded={false} selected={selectedTaskId === task.id}
            optimisticRun={optimisticRun} probe={probe} runs={[]}
            onToggle={() => onToggle(task.id)} onDelete={() => onDelete(task.id)}
            onRunNow={() => onRun(task.id)} onAbortRun={runId => onAbortRun(task.id, runId)} onExpand={() => onTask(task.id)} />;
        }} />
    </div>
    {entities.selectedAgent && <div className="tide-workspace__sessions" style={{ borderTop: '1px solid var(--glass-border)',
      paddingTop: 'var(--space-3)', marginTop: 'var(--space-3)' }}>
      <div data-workspace-caption style={sectionLabel}>{t('tide.page.sessions', { count: entities.sessionList.length })}</div>
      <div style={{ flex: 1, overflowY: 'auto', maxHeight: '30vh' }}>
        {entities.sessionList.length === 0 && <div style={{ fontSize: 'var(--text-xs)',
          color: 'var(--glass-text-muted)', padding: 'var(--space-2)' }}>
          {t('tide.page.noSessions')}</div>}
        {entities.sessionList.map(session => <button type="button" key={`${session.agentId}:${session.id}`}
          className="tide-session-link" aria-pressed={selectedSessionId === session.id}
          onClick={() => onSession(session.id)}
          title={session.title}>
          <TideIcon name="message" /><span className="tide-session-link__content">
          <strong className="text-truncate">{session.title}</strong>
          <small>
            {t('tide.page.sessionMeta', { count: session.messageCount,
              time: formatRelative(session.updatedAt, locale) })}</small>
          </span>
        </button>)}
      </div>
    </div>}
    </div>
  </div>;
}
