/**
 * 信风工具栏 — 工作流名称 + 保存 + 运行/停止 + 状态
 */

import { useState, useEffect } from 'react';
import type { WorkflowMode } from '../../types';
import { phasePresentation, type ExecutionPhase } from '../hooks/execution-phase';
import { useLocale } from '../../../i18n/LocaleContext';
import type { MessageKey } from '../../../i18n/locale';

const PHASE_KEY: Record<ExecutionPhase, MessageKey> = {
  idle: 'tradewind.phase.idle', running: 'tradewind.phase.running',
  completed: 'tradewind.phase.completed', stopped: 'tradewind.phase.stopped',
  failed: 'tradewind.phase.failed', interrupted: 'tradewind.phase.interrupted',
};

interface ToolbarProps {
  runDisabled?: boolean;
  stopDisabled?: boolean;
  disabledReason?: string;
  orchestration?: 'strict' | 'handoff';
  workflowId: string;
  workflowName: string;
  activeWorkflowId?: string | null;
  running: boolean;
  phase: ExecutionPhase;
  saveTime: number | null;
  saving?: boolean;
  openingWorkspace?: boolean;
  sidebarVisible?: boolean;
  profileVisible?: boolean;
  onRun: (mode: WorkflowMode) => void;
  onToggleProfiles: () => void;
  onStop: () => void;
  onSave: () => void;
  onOpenWorkspace: () => void;
  onSetWorkflowName: (name: string) => void;
  onLoadList: () => void;
}

export function Toolbar({
  workflowId, workflowName, activeWorkflowId, running, phase, saveTime, saving, openingWorkspace,
  sidebarVisible, profileVisible = false, onRun, onToggleProfiles, onStop, onSave, onOpenWorkspace, onSetWorkflowName,
  onLoadList, runDisabled, stopDisabled, disabledReason, orchestration,
}: ToolbarProps) {
  const { t, locale } = useLocale();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(workflowName);
  const [showSaved, setShowSaved] = useState(false);

  // saveTime 变化时显示提示，3 秒后淡出
  useEffect(() => {
    if (!saveTime) return;
    setShowSaved(true);
    const timer = setTimeout(() => setShowSaved(false), 3000);
    return () => clearTimeout(timer);
  }, [saveTime]);

  const startEdit = () => {
    setDraft(workflowName);
    setEditing(true);
  };

  const commitEdit = () => {
    setEditing(false);
    const name = draft.trim();
    if (name && name !== workflowName) onSetWorkflowName(name);
  };

  const formatTime = (ts: number) => {
    const d = new Date(ts);
    return `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`;
  };
  const status = phasePresentation[phase];
  const listLabel = locale === 'zh-CN' ? '显示或收起工作流列表' : 'Toggle workflow list';
  const flowType = orchestration === 'strict'
    ? (locale === 'zh-CN' ? '严格依赖' : 'Strict dependencies')
    : (locale === 'zh-CN' ? '条件交接' : 'Conditional handoff');
  const externalRun = running && activeWorkflowId && activeWorkflowId !== workflowId
    ? (locale === 'zh-CN' ? `运行中：${activeWorkflowId}` : `Running: ${activeWorkflowId}`)
    : null;

  return (
    <div className="tw-toolbar">
      <div className="tw-toolbar__left">
        <button type="button" className="tw-toolbar__btn tw-toolbar__btn--list work-control" onClick={onLoadList}
          aria-expanded={sidebarVisible} aria-controls={sidebarVisible ? 'tw-workflow-sidebar' : undefined}
          aria-label={listLabel} title={listLabel}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="3" y="4" width="18" height="16" rx="3" /><path d="M9 4v16" />
          </svg>
        </button>
        {editing ? (
          <input
            className="tw-toolbar__name-input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitEdit}
            onKeyDown={(e) => { if (e.key === 'Enter') commitEdit(); }}
            autoFocus
          />
        ) : (
          <div className="tw-toolbar__name-group" onDoubleClick={startEdit} title={workflowId}>
            <span data-workspace-caption className="tw-toolbar__title">{workflowName || t('tradewind.untitled')}</span>
            <div className="tw-toolbar__meta">
              {orchestration && <span>{flowType}</span>}
              {showSaved && saveTime && <span className="tw-toolbar__saved-hint" role="status">
                {t('tradewind.toolbar.savedAt', { time: formatTime(saveTime) })}
              </span>}
            </div>
          </div>
        )}
      </div>
      <div className="tw-toolbar__actions">
        <button type="button" className="tw-toolbar__btn tw-toolbar__btn--save work-control" onClick={onSave} aria-busy={saving}>
          {t(saving ? 'tradewind.toolbar.saving' : 'tradewind.toolbar.save')}
        </button>
        <button type="button" className="tw-toolbar__workspace-btn work-control" onClick={onOpenWorkspace} disabled={openingWorkspace}
          aria-busy={openingWorkspace} title={t('tradewind.toolbar.workspaceTitle')}>
          <span className="tw-toolbar__workspace-btn-icon" aria-hidden="true">↗</span>
          <span>{t(openingWorkspace ? 'tradewind.toolbar.openingWorkspace' : 'tradewind.toolbar.openWorkspace')}</span>
        </button>
        {running ? (
          <button type="button" className="tw-toolbar__btn tw-toolbar__btn--stop work-control" onClick={onStop} disabled={stopDisabled}>
            <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
              <rect x="3" y="3" width="10" height="10" rx="1" />
            </svg>
            {t('tradewind.toolbar.stop')}
          </button>
        ) : (
          <>
            <button
              type="button"
              className="tw-toolbar__btn tw-toolbar__btn--run work-control"
              onClick={() => onRun('manual')}
              disabled={runDisabled}
              title={disabledReason ?? t('tradewind.toolbar.manualTitle')}
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                <path d="M4 2.5l9 5.5-9 5.5z" />
              </svg>
              {t('tradewind.toolbar.manualRun')}
            </button>
            <button
              type="button"
              className="tw-toolbar__btn tw-toolbar__btn--auto work-control"
              onClick={onToggleProfiles}
              disabled={runDisabled}
              aria-expanded={profileVisible}
              aria-controls="tw-profile-panel"
              title={disabledReason ?? t('tradewind.toolbar.autoTitle')}
            >
              {t('tradewind.toolbar.autoRun')}
              <svg className="tw-toolbar__chevron" width="12" height="12" viewBox="0 0 12 12" fill="none"
                stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="m3 4.5 3 3 3-3" />
              </svg>
            </button>
          </>
        )}
        <div className={`tw-toolbar__status tw-toolbar__status--${status.tone}`} role="status" title={externalRun ?? undefined}>
          {externalRun ?? t(PHASE_KEY[phase])}
        </div>
      </div>
    </div>
  );
}
