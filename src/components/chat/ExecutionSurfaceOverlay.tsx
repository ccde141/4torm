import { createPortal } from 'react-dom';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import ExecutionSurfaceViewport from './ExecutionSurfaceViewport';
import { findExecutionSurfaceCapability, getExecutionSurfaceCapability } from './execution-surface-capability';
import {
  selectOpenExecutionSurfaceItems,
  canTerminateExecution,
  type ExecutionSurfaceItem,
} from './execution-surface';
import { useLocale } from '../../i18n/LocaleContext';
import { observationTone } from './taskboard-observations';
import { SecondaryPanelHeader } from '../common/SecondaryPanelHeader';

type Scope = 'conversation' | 'cyclone';

export default function ExecutionSurfaceOverlay({
  scope,
  ownerId,
  items,
  openIds,
  activeId,
  reservedRight,
  onSelect,
  onCloseTab,
  closingId,
  error,
  onTerminate,
  onClose,
}: {
  scope: Scope;
  ownerId: string;
  items: ExecutionSurfaceItem[];
  openIds: readonly string[];
  activeId: string | null;
  reservedRight: number;
  onSelect: (id: string) => void;
  onCloseTab: (id: string) => void;
  closingId?: string | null;
  error?: string;
  onTerminate: (id: string) => void;
  onClose: () => void;
}) {
  const { t } = useLocale();
  const tabs = selectOpenExecutionSurfaceItems(items, openIds);
  const selected = tabs.find(item => item.id === activeId);
  const isMonsoon = scope === 'conversation';
  const titleId = useId();
  const available = isMonsoon ? items.filter(item => !openIds.includes(item.id) && findExecutionSurfaceCapability(item.viewer)) : [];
  const Toolbar = isMonsoon ? 'div' : 'header';
  const backdrop = useRef<HTMLDivElement>(null);
  const pendingExit = useRef<(() => void) | null>(null);
  const [leaving, setLeaving] = useState(false);
  const hasSelection = Boolean(selected);
  useLayoutEffect(() => {
    if (!isMonsoon || !hasSelection) return;
    const opener = document.activeElement;
    const application = document.getElementById('root');
    const wasInert = application?.inert ?? false;
    backdrop.current?.querySelector<HTMLButtonElement>('.secondary-panel__close')?.focus({ preventScroll: true });
    if (application) application.inert = true;
    return () => {
      if (application) application.inert = wasInert;
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [isMonsoon, hasSelection]);
  useLayoutEffect(() => {
    // Selecting the last unopened run removes its picker; keep keyboard focus in the pane.
    if (isMonsoon && activeId && document.activeElement === document.body) {
      backdrop.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
    }
  }, [isMonsoon, activeId]);
  function dismiss(action: () => void) {
    if (pendingExit.current) return;
    if (!isMonsoon || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { action(); return; }
    pendingExit.current = action;
    setLeaving(true);
  }
  useLayoutEffect(() => {
    if (!leaving) return;
    let current = true;
    const animations = backdrop.current?.getAnimations() ?? [];
    const finish = () => {
      if (!current) return;
      current = false;
      const action = pendingExit.current;
      pendingExit.current = null;
      setLeaving(false);
      action?.();
    };
    // Detaching Electron's native view may pause the compositor's animation clock.
    const end = Math.max(0, ...animations.map(animation => Number(animation.effect?.getComputedTiming().endTime) || 0));
    const timer = window.setTimeout(finish, end);
    void Promise.allSettled(animations.map(animation => animation.finished)).then(finish);
    return () => { current = false; window.clearTimeout(timer); };
  }, [leaving]);
  if (!selected) return null;

  return createPortal(
    <div ref={backdrop} inert={leaving} data-closing={leaving || undefined}
      className={`execution-surface-backdrop${isMonsoon ? ' monsoon-execution-backdrop secondary-panel-backdrop' : ''}`}
      style={isMonsoon ? undefined : { ...backdropStyle, right: reservedRight }}>
      <section className={`execution-surface-panel${isMonsoon ? ' monsoon-execution-panel secondary-panel' : ''}`}
        role="dialog" aria-modal="true" aria-label={isMonsoon ? undefined : t('chat.execution.window')} aria-labelledby={isMonsoon ? titleId : undefined}
        onKeyDown={isMonsoon ? event => {
          if (event.key === 'Escape' && !event.defaultPrevented) {
            event.stopPropagation();
            dismiss(onClose);
          } else if (event.key === 'Tab') {
            const controls = event.currentTarget.querySelectorAll<HTMLElement>('button:enabled, select:enabled, [href], [tabindex="0"]');
            const first = controls[0];
            const last = controls[controls.length - 1];
            if ((event.shiftKey && document.activeElement === first) || (!event.shiftKey && document.activeElement === last)) {
              event.preventDefault();
              (event.shiftKey ? last : first)?.focus();
            }
          }
        } : undefined}
        style={isMonsoon ? undefined : { ...panelStyle, ...cycloneDimensions }}>
        {isMonsoon && <SecondaryPanelHeader title={t('chat.taskboard.executionView')} titleId={titleId}
          context={`${t('dashboard.feature.monsoon')} / ${t('chat.taskboard.title')}`}
          closeLabel={t('chat.execution.collapse')} onClose={() => dismiss(onClose)} />}
        <Toolbar className={isMonsoon ? 'secondary-panel__toolbar' : undefined} style={isMonsoon ? undefined : headerStyle}>
          <div className="execution-surface-tabs" style={tabListStyle} aria-label={t('chat.execution.openTabs')}>
            {tabs.map(item => <div className="execution-surface-tab" key={item.id} style={tabItemStyle}>
              <button className={`execution-surface-tab__select${isMonsoon ? ' work-tile work-control' : ''}`}
                type="button" onClick={() => onSelect(item.id)} title={item.command} aria-pressed={item.id === selected.id}
                data-work-tone={isMonsoon ? observationTone(item.status) : undefined} style={isMonsoon ? undefined : { ...tabStyle, ...(item.id === selected.id ? activeTabStyle : {}) }}>
                {!isMonsoon && <span style={{ ...dotStyle, ...(item.status === 'failed' ? failedDotStyle : {}) }} />}
                <span style={tabLabelStyle}>{tabLabel(item, fallbackLabel(item.viewer))}</span>
              </button>
              <button className={`execution-surface-tab__close${isMonsoon ? ' work-control' : ''}`} type="button"
                onClick={() => tabs.length === 1 ? dismiss(() => onCloseTab(item.id)) : onCloseTab(item.id)}
                title={t('chat.execution.closeTab')} aria-label={t('chat.execution.closeTabNamed', { name: tabLabel(item, fallbackLabel(item.viewer)) })} style={tabCloseStyle}>×</button>
            </div>)}
          </div>
          {available.length > 0 && <select className="execution-surface-open work-control" value=""
            aria-label={t('chat.taskboard.openAnotherExecution')} title={t('chat.taskboard.openAnotherExecution')}
            onChange={event => onSelect(event.currentTarget.value)}>
            <option disabled value="">{t('chat.taskboard.openAnotherExecution')}</option>
            {available.map(item => <option key={item.id} value={item.id}>{tabLabel(item, fallbackLabel(item.viewer))}</option>)}
          </select>}
          {canTerminateExecution(selected) && (
            <button className={`execution-surface-action execution-surface-action--danger${isMonsoon ? ' work-control' : ''}`} type="button" onClick={() => onTerminate(selected.id)} disabled={closingId === selected.id || selected.status === 'cancelling'} style={terminateStyle}>
              {selected.viewer === 'browser'
                ? t(closingId === selected.id || selected.status === 'cancelling' ? 'chat.execution.closingBrowser' : 'chat.execution.closeBrowser')
                : t(closingId === selected.id || selected.status === 'cancelling' ? 'chat.execution.terminating' : 'chat.execution.terminate')}
            </button>
          )}
          {!isMonsoon && <button className="execution-surface-action execution-surface-action--icon" type="button" onClick={onClose} title={t('chat.execution.collapse')} aria-label={t('chat.execution.collapse')} style={closeStyle}>×</button>}
        </Toolbar>
        {isMonsoon && error && <div role="alert" className="execution-surface-error">{error}</div>}
        <div className={isMonsoon ? 'execution-surface-viewport' : undefined} style={contentStyle}>
          <ExecutionSurfaceViewport scope={scope} ownerId={ownerId} item={selected} onBack={() => dismiss(onClose)} suspendNativeSurface={leaving || closingId === selected.id} />
        </div>
      </section>
    </div>, document.body
  );

  function fallbackLabel(viewer?: string): string {
    if (viewer === 'browser') return t('chat.execution.browser');
    if (viewer === 'computer') return t('chat.execution.computer');
    return t('chat.execution.terminal');
  }
}

function tabLabel(item: ExecutionSurfaceItem, fallback: string): string {
  const capability = getExecutionSurfaceCapability(item.viewer);
  return item.command.replace(capability.commandPrefix ?? /$^/, '') || fallback;
}

const backdropStyle: React.CSSProperties = {
  position: 'fixed',
  left: 0,
  top: 0,
  bottom: 0,
  zIndex: 200,
  display: 'grid',
  placeItems: 'center',
  padding: '12px',
  background: 'rgba(4, 12, 18, 0.36)',
  backdropFilter: 'blur(5px)',
  WebkitBackdropFilter: 'blur(5px)',
};
const cycloneDimensions: React.CSSProperties = {
  width: 'min(70vw, 1180px)',
  maxWidth: 'calc(100vw - 48px)',
  height: 'min(78vh, 840px)',
  maxHeight: 'calc(100vh - 24px)',
};
const panelStyle: React.CSSProperties = {
  overflow: 'hidden',
  display: 'flex',
  flexDirection: 'column',
  border: '1px solid var(--glass-border)',
  borderRadius: 'var(--radius-md)',
  background: 'var(--glass-bg-strong)',
  boxShadow: '0 20px 64px -24px rgba(0, 0, 0, 0.72)',
};
const headerStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', minWidth: 0, gap: 'var(--space-2)', padding: 'var(--space-2) var(--space-3)', borderBottom: '1px solid var(--glass-border)' };
const tabListStyle: React.CSSProperties = { minWidth: 0, flex: 1, display: 'flex', gap: 'var(--space-1)', overflowX: 'auto' };
const tabItemStyle: React.CSSProperties = { flex: '0 1 190px', minWidth: 108, display: 'flex', alignItems: 'center', overflow: 'hidden' };
const tabStyle: React.CSSProperties = { minWidth: 0, flex: 1, display: 'flex', alignItems: 'center', gap: 6, overflow: 'hidden', padding: '5px 8px', appearance: 'none', border: '1px solid transparent', borderRadius: 'var(--radius-sm)', background: 'transparent', color: 'var(--color-text-tertiary)', cursor: 'pointer', fontSize: 'var(--text-xs)', textAlign: 'left' };
const tabCloseStyle: React.CSSProperties = { width: 24, height: 24, flexShrink: 0, appearance: 'none', border: 'none', borderRadius: 'var(--radius-sm)', background: 'transparent', color: 'var(--color-text-tertiary)', cursor: 'pointer', fontSize: '15px', lineHeight: 1 };
const terminateStyle: React.CSSProperties = { height: 26, flexShrink: 0, padding: '0 var(--space-2)', appearance: 'none', border: '1px solid rgba(248, 113, 113, 0.5)', borderRadius: 'var(--radius-sm)', background: 'rgba(220, 38, 38, 0.16)', color: '#fecaca', cursor: 'pointer', fontSize: 'var(--text-xs)' };
const activeTabStyle: React.CSSProperties = { borderColor: 'var(--glass-border)', background: 'var(--glass-bg)', color: 'var(--color-text-primary)' };
const dotStyle: React.CSSProperties = { width: 6, height: 6, flexShrink: 0, borderRadius: '50%', background: 'var(--color-accent)', boxShadow: '0 0 7px var(--color-accent-glow)' };
const failedDotStyle: React.CSSProperties = { background: 'var(--color-error)', boxShadow: 'none' };
const tabLabelStyle: React.CSSProperties = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
const closeStyle: React.CSSProperties = { width: 24, height: 24, flexShrink: 0, appearance: 'none', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-sm)', background: 'transparent', color: 'var(--color-text-secondary)', cursor: 'pointer', fontSize: '14px' };
const contentStyle: React.CSSProperties = { minHeight: 0, flex: 1 };
