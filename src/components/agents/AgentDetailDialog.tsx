import { lazy, Suspense, useCallback, useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { createPortal, flushSync } from 'react-dom';
import type { Agent } from '../../types';
import type { AgentActivityView } from './dashboard-activity';
import AgentAvatar from './AgentAvatar';
import AgentCard from './AgentCard';
import AgentActivityOverview from './AgentActivityOverview';
import AgentActivityStats from './AgentActivityStats';
import AgentDetailNav from './AgentDetailNav';
import AgentConfigModal from './AgentConfigModal';
import MemoryPanel from './MemoryPanel';
import { AGENT_CONFIG_TABS, AGENT_CONFIG_TAB_LABELS, isAgentConfigTab,
  type AgentConfigTab } from './AgentConfigTabs';
import { useLocale } from '../../i18n/LocaleContext';
import { activityStatusLabel, agentActivityTone } from './agent-card-view';
import { useConfirm } from '../common/ConfirmDialog';
import { SecondaryPanelHeader } from '../common/SecondaryPanelHeader';
import type { AgentPromptProfile } from '../../../server/src/shared/agent-prompt-profile';
import AgentWorkStyleControl from './AgentWorkStyleControl';
import '../../styles/components/agent-detail.css';

const WorkRecordsPanel = lazy(() => import('./WorkRecordsPanel'));

interface Rect { left: number; top: number; width: number; height: number }
interface Props {
  agent: Agent;
  activity: AgentActivityView;
  origin: Rect;
  onClose: () => void;
  onSaveConfig: () => void;
  onSaveWorkStyle: (agentId: string, profile: AgentPromptProfile) => void;
  onDelete: () => void;
  onNavigate?: (page: string, targetId?: string) => void;
}

function focusWithin(dialog: HTMLElement, event: KeyboardEvent) {
  if (event.key !== 'Tab') return;
  const controls = [...dialog.querySelectorAll<HTMLElement>(
    'button, input, select, textarea, a[href], [tabindex]')]
    .filter(control => control.tabIndex >= 0 && !control.matches(':disabled')
      && !control.closest('[inert]') && control.getClientRects().length > 0);
  if (!controls.length) return;
  const first = controls[0];
  const last = controls[controls.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault(); last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault(); first.focus();
  }
}

export default function AgentDetailDialog(props: Props) {
  const { t } = useLocale();
  const confirm = useConfirm();
  const titleId = useId();
  const { agent, activity, origin, onClose, onSaveConfig, onDelete, onNavigate } = props;
  const [rect, setRect] = useState(origin);
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const deletingRef = useRef(false);
  const [section, setSection] = useState<'overview' | 'stats' | AgentConfigTab | 'memory' | 'work-records'>('overview');
  const [configVisited, setConfigVisited] = useState(false);
  const [memoryVisited, setMemoryVisited] = useState(false);
  const dialogRef = useRef<HTMLElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const closingRef = useRef(false);
  const finishedRef = useRef(false);
  const sourceRef = useRef<HTMLElement | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const finishClose = useCallback(() => {
    if (!closingRef.current || finishedRef.current) return;
    finishedRef.current = true;
    const source = sourceRef.current;
    // Return focus only after the grid has made the original card visible.
    flushSync(() => closeRef.current());
    requestAnimationFrame(() => {
      if (source?.isConnected && source.getClientRects().length > 0) source.focus();
      else document.querySelector<HTMLElement>('.dashboard__style-filter [aria-pressed="true"]')?.focus();
    });
  }, []);
  const close = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    setClosing(true); setOpen(false);
    const source = document.querySelector<HTMLElement>(`[data-agent-card="${CSS.escape(agent.id)}"]`);
    sourceRef.current = source;
    const bounds = source?.getBoundingClientRect();
    if (bounds) setRect(bounds);
  }, [agent.id]);

  const remove = async () => {
    if (deletingRef.current) return;
    deletingRef.current = true;
    try {
      if (!await confirm({ title: t('agent.deleteTitle', { name: agent.name }),
        message: t('agent.deleteWarning'), confirmText: t('common.delete'), danger: true })) return;
      onDelete();
      close();
    } finally { deletingRef.current = false; }
  };

  useEffect(() => {
    if (!closing) return;
    let mounted = true;
    // Also handles reduced motion, unchanged bounds, and interrupted transitions.
    const geometry = frameRef.current?.getAnimations() ?? [];
    void Promise.allSettled(geometry.map(animation => animation.finished)).then(() => {
      if (mounted) finishClose();
    });
    return () => { mounted = false; };
  }, [closing, finishClose]);

  useEffect(() => {
    const frame = requestAnimationFrame(() => { if (!closingRef.current) setOpen(true); });
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || closingRef.current) return;
      if (event.key === 'Escape') close();
      else if (dialogRef.current) focusWithin(dialogRef.current, event);
    };
    window.addEventListener('keydown', keydown);
    return () => { cancelAnimationFrame(frame); window.removeEventListener('keydown', keydown); };
  }, [close]);

  useEffect(() => {
    if (open) dialogRef.current?.querySelector<HTMLButtonElement>('.secondary-panel__close')?.focus({ preventScroll: true });
  }, [open]);

  const configSection = isAgentConfigTab(section);
  const navItems = [
    { id: 'overview', label: t('dashboard.detail.overview') },
    { id: 'stats', label: t('dashboard.detail.statistics') },
    ...AGENT_CONFIG_TABS.map(id => ({ id, label: t(id === 'basic'
      ? 'dashboard.detail.configure' : AGENT_CONFIG_TAB_LABELS[id]) })),
    { id: 'memory', label: t('dashboard.detail.memory') },
    { id: 'work-records', label: t('workRecords.title') },
  ] as const;
  const selectSection = (id: typeof section) => {
    setSection(id);
    if (isAgentConfigTab(id)) setConfigVisited(true);
    if (id === 'memory') setMemoryVisited(true);
  };
  return createPortal(<>
    <div className={`secondary-panel-backdrop agent-detail__scrim${open && !closing ? ' agent-detail__scrim--open' : ''}`}
      aria-hidden="true" onClick={close} />
    <div ref={frameRef} className={`agent-detail${open && !closing ? ' agent-detail--open' : ''}${closing ? ' agent-detail--closing' : ''}`}
      style={{
        '--agent-card-x': `${rect.left + rect.width / 2}px`,
        '--agent-card-y': `${rect.top + rect.height / 2}px`,
        '--agent-card-width': `${rect.width}px`, '--agent-card-height': `${rect.height}px`,
      } as CSSProperties}>
      <div className="agent-detail__card-preview" inert aria-hidden="true">
        <AgentCard agent={agent} activity={activity} onClick={close} />
      </div>
      <section ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId}
        className="secondary-panel agent-detail__content" inert={closing}>
        <SecondaryPanelHeader title={agent.name} titleId={titleId}
          context={`${agent.role || t('dashboard.agent')} · ${agent.id}`}
          leading={<AgentAvatar agent={agent} className="agent-detail__avatar" fallback={agent.name[0]} />}
          actions={<span className="agent-detail__status" data-work-tone={agentActivityTone[activity.kind]}>
            <i aria-hidden="true" /> {activityStatusLabel(activity, t)}</span>}
          closeLabel={t('dashboard.detail.close')} onClose={close} />
        <div className="agent-detail__body">
          <AgentDetailNav items={navItems} active={section}
            label={t('dashboard.detail.navigation')} onSelect={selectSection} />
          <div className="agent-detail__sections">
          <section className="agent-detail__section agent-detail__section--overview" hidden={section !== 'overview'}>
            <AgentWorkStyleControl agent={agent} onSaved={props.onSaveWorkStyle} />
            <AgentActivityOverview agentId={agent.id} activity={activity}
              onNavigate={onNavigate ? (page, targetId) => {
              close(); onNavigate(page, targetId);
            } : undefined} />
          </section>
          <section className="agent-detail__section" hidden={section !== 'stats'}>
            <AgentActivityStats activity={activity} />
          </section>
          <section className="agent-detail__section agent-detail__section--editor" hidden={!configSection}>
            <div className="agent-detail__section-title"><h3>{navItems.find(entry => entry.id === section)?.label}</h3></div>
            {configVisited && <AgentConfigModal mode="embedded" agent={agent}
              tab={isAgentConfigTab(section) ? section : 'basic'}
              onClose={() => setSection('overview')} onSave={onSaveConfig} />}
          </section>
          <section className="agent-detail__section agent-detail__section--memory" hidden={section !== 'memory'}>
            <div className="agent-detail__section-title"><h3>{t('memory.title')}</h3></div>
            {memoryVisited && <MemoryPanel key={agent.id} embedded agentId={agent.id} agentName={agent.name} />}
          </section>
          <section className="agent-detail__section" hidden={section !== 'work-records'}>
            {section === 'work-records' && <Suspense fallback={<p role="status">{t('workRecords.loading')}</p>}>
              <WorkRecordsPanel key={agent.id} agentId={agent.id} onOpenSession={onNavigate
                ? sessionId => { close(); onNavigate('chat', sessionId); } : undefined} />
            </Suspense>}
          </section>
          </div>
        </div>
        <footer className="agent-detail__foot">
          <button type="button" className="agent-detail__danger" onClick={() => void remove()}>{t('common.delete')}</button>
        </footer>
      </section>
    </div>
  </>, document.body);
}
