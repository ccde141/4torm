import { useRef, useState } from 'react';
import type { TideTask, TideRunRecord } from '../../api/tide';
import { tideRunIdentity } from './tide-run-identity';
import type { CollaborationProbeItem } from '../../api/collaboration';
import { formatRelative, formatSchedule } from './tide-styles';
import { resolveTideRuntime, visibleTideNextRun, type TideRuntimeKind } from './tide-runtime';
import { useLocale } from '../../i18n/LocaleContext';
import type { MessageKey } from '../../i18n/locale';
import { useConfirm } from '../../components/common/ConfirmDialog';
import { ActionButton, StatusBadge, type OperationalTone } from '../../components/common/ControlPrimitives';

interface TaskItemProps {
  task: TideTask;
  expanded: boolean;
  selected: boolean;
  optimisticRun?: boolean;
  probe?: CollaborationProbeItem;
  runs: TideRunRecord[];
  onToggle: () => void;
  onDelete: () => Promise<void> | void;
  onRunNow: () => void;
  onAbortRun: (runId: string) => Promise<void>;
  onExpand: () => void;
}

const STATUS_KEYS: Record<TideRuntimeKind, MessageKey> = {
  scheduled: 'tide.task.status.scheduled', queued: 'tide.task.status.queued',
  running: 'tide.task.status.executing', waiting: 'tide.task.status.waiting',
  completed: 'tide.task.status.completed', paused: 'tide.task.status.paused',
  aborted: 'tide.task.status.aborted', failed: 'tide.task.status.failed',
  crashed: 'tide.task.status.crashed',
};

const STATUS_TONES: Record<TideRuntimeKind, OperationalTone> = {
  scheduled: 'idle', queued: 'working', running: 'working',
  waiting: 'attention', completed: 'success', paused: 'attention',
  aborted: 'attention', failed: 'error', crashed: 'error',
};

export default function TaskItem({ task, expanded, selected, optimisticRun, probe, runs,
  onToggle, onDelete, onRunNow, onAbortRun, onExpand }: TaskItemProps) {
  const { t, locale } = useLocale();
  const confirm = useConfirm();
  const [deleting, setDeleting] = useState(false);
  const deletionPending = useRef(false);
  const [stopping, setStopping] = useState(false);
  const stopPending = useRef(false);
  const runtime = resolveTideRuntime(task, probe, Boolean(optimisticRun));
  const runId = runtime.active && !optimisticRun ? probe?.runId : undefined;
  const statusLabel = t(STATUS_KEYS[runtime.kind]);
  const tone = STATUS_TONES[runtime.kind];

  const remove = async () => {
    if (deletionPending.current || runtime.active) return;
    deletionPending.current = true;
    setDeleting(true);
    try {
      if (await confirm({ title: t('tide.task.deleteTitle', { name: task.name }),
        message: t('tide.task.deleteMessage'), confirmText: t('common.delete'), danger: true })) await onDelete();
    } finally { deletionPending.current = false; setDeleting(false); }
  };
  const stop = async () => {
    if (!runId || stopPending.current) return;
    stopPending.current = true;
    setStopping(true);
    try { await onAbortRun(runId); }
    finally { stopPending.current = false; setStopping(false); }
  };

  return (
    <div
      className="work-tile work-control tide-task-card glass-panel-backing"
      aria-selected={selected}
      data-indicator={tone === 'idle' ? undefined : tone}
      style={{ padding: '11px 13px', marginBottom: '8px', fontSize: 'var(--text-xs)', cursor: 'pointer', '--work-radius': '12px' } as React.CSSProperties}
      onClick={onExpand}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
        <span className="text-truncate" style={{ fontWeight: 'var(--font-semibold)', color: 'var(--color-text-primary)', fontSize: '13px' }}>
          {task.name}
        </span>
        <StatusBadge tone={tone}>{statusLabel}</StatusBadge>
      </div>

      <div style={{ color: 'var(--glass-text-secondary)', marginBottom: '3px' }}>
        {t('tide.task.scheduleRepeat', { schedule: formatSchedule(task.schedule, locale), count: task.repeatCount === -1 ? t('tide.task.forever') : task.repeatCount })}
      </div>

      <div style={{ color: 'var(--glass-text-muted)', marginBottom: '8px' }}>
        {t('tide.task.lastNext', { last: formatRelative(task.lastRun, locale), next: formatRelative(visibleTideNextRun(task), locale) })}
      </div>

      {runtime.error && (
        <div style={{ color: 'var(--work-error-lamp)', marginBottom: '6px' }} title={runtime.error} className="text-truncate">
          {runtime.error}
        </div>
      )}

      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }} onClick={e => e.stopPropagation()}>
        <ActionButton compact onClick={onToggle} disabled={deleting || task.sessionCleanupPending}>
          {task.enabled ? t('tide.task.pause') : t('tide.task.enable')}
        </ActionButton>
        {runId ? <ActionButton variant="danger" compact onClick={() => void stop()} disabled={stopping}>
          {t(stopping ? 'tide.task.stopping' : 'tide.task.stopRun')}
        </ActionButton> : <ActionButton variant="portal" compact
          onClick={onRunNow} disabled={runtime.active || deleting || task.sessionCleanupPending}>
          {runtime.active ? t('tide.task.running') : t('tide.task.runNow')}
        </ActionButton>}
        <ActionButton variant="danger" compact onClick={() => void remove()} disabled={deleting || runtime.active}>
          {t('tide.task.delete')}
        </ActionButton>
      </div>

      {expanded && runs.length > 0 && (
        <div style={{ marginTop: '8px', borderTop: '1px solid var(--surface-hairline)', paddingTop: '6px' }}>
          {runs.map(r => (
            <div key={tideRunIdentity(r)} style={{ marginBottom: '3px', color: 'var(--glass-text-muted)' }}>
              <span style={{ color: r.status === 'success' ? 'var(--work-success-lamp)'
                : r.status === 'aborted' ? 'var(--glass-text-secondary)' : 'var(--work-error-lamp)' }}>
                {r.status === 'success' ? 'OK' : r.status === 'aborted' ? t('tide.task.status.aborted') : 'ERR'}
              </span>
              {' '}{t('tide.task.runMeta', { time: formatRelative(r.timestamp, locale), duration: r.durationMs, turns: r.turns })}
              {r.error && <span style={{ color: r.status === 'aborted'
                ? 'var(--glass-text-secondary)' : 'var(--work-error-lamp)' }}> {r.error.slice(0, 40)}</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
