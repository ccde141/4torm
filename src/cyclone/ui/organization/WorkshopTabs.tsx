import { useLayoutEffect, useRef } from 'react';
import ComposerDraftLabel from '../../../components/common/ComposerDraftLabel';
import { useLocale } from '../../../i18n/LocaleContext';
import { tabKey, type WorkspaceTab } from './workspace-tabs';

export type WorkspaceTabStatus = 'running' | 'waiting' | 'unknown' | 'failed' | 'unread' | null;

interface Props {
  tabs: WorkspaceTab[];
  activeKey: string | null;
  statusFor(tab: WorkspaceTab): WorkspaceTabStatus;
  hasDraft(tab: WorkspaceTab): boolean;
  onSelect(tab: WorkspaceTab): void;
  onClose(tab: WorkspaceTab): void;
}

export function WorkshopTabs({ tabs, activeKey, statusFor, hasDraft, onSelect, onClose }: Props) {
  const { t } = useLocale();
  const trackRef = useRef<HTMLDivElement>(null);
  const markerRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const track = trackRef.current;
    const marker = markerRef.current;
    if (!track || !marker) return;
    const active = track.querySelector<HTMLElement>('.cyclone-workspace-tab.active');
    marker.hidden = !active;
    if (!active) return;
    const measure = () => {
      marker.style.transform = `translateX(${active.offsetLeft}px)`;
      marker.style.width = `${active.offsetWidth}px`;
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(track);
    track.querySelectorAll('.cyclone-workspace-tab').forEach(tab => observer.observe(tab));
    return () => observer.disconnect();
  }, [activeKey, tabs]);
  const statusText = (status: Exclude<WorkspaceTabStatus, null>) => t(`cyclone.tabs.${status}`);
  return <nav className="cyclone-workspace-tabs" aria-label={t('cyclone.org.title')}>
    <div ref={trackRef} className="cyclone-workspace-tabs__track">
      <span className="cyclone-workspace-tabs__rail" aria-hidden="true" />
      <span ref={markerRef} className="cyclone-workspace-tabs__marker" aria-hidden="true" hidden />
      {tabs.map(tab => {
        const key = tabKey(tab);
        const status = statusFor(tab);
        return <div key={key} className={`cyclone-workspace-tab${activeKey === key ? ' active' : ''}`}>
          <button type="button" className="cyclone-workspace-tab__main" aria-current={activeKey === key ? 'page' : undefined} onClick={() => onSelect(tab)}>
            <span aria-hidden="true">{tab.kind === 'room' ? '#' : '◈'}</span>
            <span>{tab.title}</span>
            {hasDraft(tab) && <ComposerDraftLabel />}
            {status && <span className={`cyclone-workspace-tab__status ${status}`}>{statusText(status)}</span>}
          </button>
          <button type="button" className="cyclone-workspace-tab__close" onClick={() => onClose(tab)}
            aria-label={t('cyclone.tabs.close', { title: tab.title })}>×</button>
        </div>;
      })}
    </div>
  </nav>;
}
