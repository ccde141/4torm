/**
 * ============================================================
 *  Sidebar Component
 * ============================================================
 *  左侧导航栏。包含品牌、导航项、用户信息。
 * ============================================================
 */

import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { NavItem } from '../../types';
import { getSkinConfig, subscribeSkin, type SkinConfig } from '../../store/skin';
import { useLocale } from '../../i18n/LocaleContext';
import type { MessageKey } from '../../i18n/locale';
import LanguageSwitch from './LanguageSwitch';
import '../../styles/components/sidebar.css';

type LocalizedNavItem = Omit<NavItem, 'label'> & { label: MessageKey };

const NAV_ITEMS: LocalizedNavItem[] = [
  { id: 'agent', label: 'nav.console', icon: 'agents' },
  { id: 'chat', label: 'nav.monsoon', icon: 'chat' },
  { id: 'convection', label: 'nav.convection', icon: 'convection' },
  { id: 'cyclone', label: 'nav.cyclone', icon: 'cyclone' },
  { id: 'tradewind', label: 'nav.tradewind', icon: 'tradewind' },
  { id: 'tide', label: 'nav.tide', icon: 'tide' },
];

const CAPABILITY_ITEMS: LocalizedNavItem[] = [
  { id: 'tools', label: 'nav.tools', icon: 'tools' },
  { id: 'skills', label: 'nav.skills', icon: 'skills' },
  { id: 'mcp', label: 'page.mcp.title', icon: 'mcp' },
];

const MANAGE_ITEMS: LocalizedNavItem[] = [
  { id: 'model', label: 'nav.models', icon: 'model' },
  { id: 'settings', label: 'nav.settings', icon: 'settings' },
];

// SVG icon components (no external deps)
const ICONS: Record<string, React.FC<{ className?: string }>> = {
  dashboard: ({ className }) => (
    <svg aria-hidden="true" className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="3" width="7" height="7" rx="1" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
      <rect x="14" y="14" width="7" height="7" rx="1" />
    </svg>
  ),
  agents: ({ className }) => (
    <svg aria-hidden="true" className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="8" r="4" />
      <path d="M4 20c0-4 4-7 8-7s8 3 8 7" />
      <circle cx="18" cy="6" r="2.5" />
    </svg>
  ),
  chat: ({ className }) => (
    <svg aria-hidden="true" className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
    </svg>
  ),
  // 对流：上下两条 U 形回路 + 路径末端 V 形箭头 = 对话在多方间持续循环交换
  convection: ({ className }) => (
    <svg aria-hidden="true" className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M6 6v7a5 5 0 0 0 5 5h0.5 l-3 -3 m3 3 l-3 3" />
      <path d="M18 18v-7a5 5 0 0 0-5-5h-0.5 l3 -3 m-3 3 l3 3" />
    </svg>
  ),
  // 信风：三道平行流动弧线，呼应"风带 + 信件传递"的隐喻
  tradewind: ({ className }) => (
    <svg aria-hidden="true" className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 8 Q 9 5, 14 8 T 21 8" />
      <path d="M3 13 Q 10 10, 16 13 T 21 13" />
      <path d="M3 18 Q 8 15, 13 18 T 19 18" />
    </svg>
  ),
  // 气旋：双交错椭圆轨道 — 群聊/私聊双轨围绕工作室核心旋转
  cyclone: ({ className }) => (
    <svg aria-hidden="true" className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <ellipse cx="12" cy="12" rx="9" ry="4" transform="rotate(-15 12 12)" />
      <ellipse cx="12" cy="12" rx="9" ry="4" transform="rotate(55 12 12)" />
      <circle cx="12" cy="12" r="2.5" />
      <circle cx="20" cy="9.5" r="1.3" fill="currentColor" />
      <circle cx="4" cy="14.5" r="1.3" fill="currentColor" />
    </svg>
  ),
  // 潮汐：波浪线 + 时钟指针，呼应"定时 + 海潮涨落"
  tide: ({ className }) => (
    <svg aria-hidden="true" className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2 18 Q 5 14, 8 18 T 14 18 T 20 18" />
      <circle cx="17" cy="9" r="5" />
      <path d="M17 7v2l1.5 1" />
    </svg>
  ),
  skills: ({ className }) => (
    <svg aria-hidden="true" className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
    </svg>
  ),
  tools: ({ className }) => (
    <svg aria-hidden="true" className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
    </svg>
  ),
  model: ({ className }) => (
    <svg aria-hidden="true" className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <rect x="6" y="6" width="12" height="12" rx="3" />
      <rect x="9" y="9" width="6" height="6" rx="1" />
      <path d="M9 3v3m6-3v3M9 18v3m6-3v3M3 9h3m-3 6h3m12-6h3m-3 6h3" />
    </svg>
  ),
  settings: ({ className }) => (
    <svg aria-hidden="true" className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  ),
  mcp: ({ className }) => (
    <svg aria-hidden="true" className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83" />
      <circle cx="12" cy="12" r="4" />
    </svg>
  ),
};

interface SidebarProps {
  activePage: string;
  collapsed: boolean;
  onNavigate: (page: string) => void;
  onWarm?: (page: string) => void;
  onToggle: () => void;
}

const Sidebar = memo(function Sidebar({ activePage, collapsed, onNavigate, onWarm, onToggle }: SidebarProps) {
  const { locale, t } = useLocale();
  const [skin, setSkin] = useState<SkinConfig>(getSkinConfig());
  const navRef = useRef<HTMLElement>(null);
  const selectionRef = useRef<HTMLSpanElement>(null);
  const previousPage = useRef(activePage);
  useEffect(() => subscribeSkin(setSkin), []);

  useLayoutEffect(() => {
    const nav = navRef.current;
    const selection = selectionRef.current;
    const current = nav?.querySelector<HTMLButtonElement>('[aria-current="page"]');
    if (!nav || !selection || !current) return;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const cancelMotion = () => selection.getAnimations().forEach(animation => animation.cancel());
    const align = (animate: boolean) => {
      const position = {
        left: `${current.offsetLeft}px`, top: `${current.offsetTop}px`,
        width: `${current.offsetWidth}px`, height: `${current.offsetHeight}px`,
      };
      if (!selection.hidden && Object.entries(position).every(([name, value]) => selection.style.getPropertyValue(name) === value)) return;
      // Read the current visual position so a new click can continue an interrupted slide.
      const from = animate && !selection.hidden && !reducedMotion.matches ? selection.getBoundingClientRect() : null;
      cancelMotion();
      Object.assign(selection.style, position);
      selection.hidden = false;
      if (from) {
        const to = selection.getBoundingClientRect();
        selection.animate([
          { transform: `translate(${from.x - to.x}px, ${from.y - to.y}px)` },
          { transform: 'none' },
        ], { duration: 200, easing: 'cubic-bezier(.2, .65, .3, 1)' });
      }
    };

    align(previousPage.current !== activePage);
    previousPage.current = activePage;
    const resize = new ResizeObserver(() => align(false));
    resize.observe(nav);
    resize.observe(current);
    const settle = () => { if (reducedMotion.matches) cancelMotion(); };
    reducedMotion.addEventListener('change', settle);
    return () => {
      resize.disconnect();
      reducedMotion.removeEventListener('change', settle);
    };
  }, [activePage, collapsed, locale]);

  const badge = skin.badge;
  const showBadge = badge?.enabled && (badge.text.trim() || badge.subtitle.trim());

  return (
    <aside className={`sidebar glass-panel-backing glass-primary-rail${collapsed ? ' sidebar--collapsed' : ''}`}>
      {/* Brand */}
      <div className="sidebar__brand">
        <div className="sidebar__brand-identity" aria-hidden={collapsed}>
          <div className="sidebar__brand-icon">
            <img className="sidebar__brand-logo" src="/favicon.svg" alt="4torm" />
          </div>
          <span className="sidebar__brand-text">4TORM</span>
        </div>
        <button
          className="sidebar__toggle"
          type="button"
          onClick={onToggle}
          title={t(collapsed ? 'nav.expand' : 'nav.collapse')}
          aria-label={t(collapsed ? 'nav.expand' : 'nav.collapse')}
          aria-controls="app-sidebar-navigation"
          aria-expanded={!collapsed}
        >
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
            <rect x="3.5" y="4" width="17" height="16" rx="3" />
            <path d="M9 4v16" />
          </svg>
        </button>
      </div>

      {/* One navigation stays mounted and interactive in both the full sidebar and icon rail. */}
      <div className="sidebar__body">
      <nav ref={navRef} id="app-sidebar-navigation" className="sidebar__nav">
        <span ref={selectionRef} className="sidebar__nav-selection" aria-hidden="true" hidden />
        <div className="sidebar__nav-group">
          <div className="sidebar__nav-label">{t('nav.workspace')}</div>
          {NAV_ITEMS.map(item => {
            const Icon = ICONS[item.icon];
            return (
              <button
                key={item.id}
                type="button"
                className={`sidebar__nav-item${activePage === item.id ? ' sidebar__nav-item--active' : ''}`}
                onClick={() => onNavigate(item.id)}
                onPointerEnter={() => onWarm?.(item.id)} onFocus={() => onWarm?.(item.id)}
                title={t(item.label)}
                aria-label={t(item.label)}
                aria-current={activePage === item.id ? 'page' : undefined}
              >
                <Icon className="sidebar__nav-icon" />
                <span className="sidebar__nav-text">{t(item.label)}</span>
                {item.badge !== undefined && (
                  <span className="sidebar__nav-badge">{item.badge}</span>
                )}
              </button>
            );
          })}
        </div>

        <div className="sidebar__nav-group">
          <div className="sidebar__nav-label">{t('nav.capabilities')}</div>
          {CAPABILITY_ITEMS.map(item => {
            const Icon = ICONS[item.icon];
            return (
              <button
                key={item.id}
                type="button"
                className={`sidebar__nav-item${activePage === item.id ? ' sidebar__nav-item--active' : ''}`}
                onClick={() => onNavigate(item.id)}
                onPointerEnter={() => onWarm?.(item.id)} onFocus={() => onWarm?.(item.id)}
                title={t(item.label)}
                aria-label={t(item.label)}
                aria-current={activePage === item.id ? 'page' : undefined}
              >
                <Icon className="sidebar__nav-icon" />
                <span className="sidebar__nav-text">{t(item.label)}</span>
              </button>
            );
          })}
        </div>

        <div className="sidebar__nav-group">
          <div className="sidebar__nav-label">{t('nav.configuration')}</div>
          {MANAGE_ITEMS.map(item => {
            const Icon = ICONS[item.icon];
            return (
              <button
                key={item.id}
                type="button"
                className={`sidebar__nav-item${activePage === item.id ? ' sidebar__nav-item--active' : ''}`}
                onClick={() => onNavigate(item.id)}
                onPointerEnter={() => onWarm?.(item.id)} onFocus={() => onWarm?.(item.id)}
                title={t(item.label)}
                aria-label={t(item.label)}
                aria-current={activePage === item.id ? 'page' : undefined}
              >
                <Icon className="sidebar__nav-icon" />
                <span className="sidebar__nav-text">{t(item.label)}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Public project and author links. */}
      <div className="sidebar__footer">
        <LanguageSwitch />
        <div className="sidebar__links-label">{t('nav.links')}</div>
        <div className="sidebar__links">
          <a className="sidebar__link" href="https://github.com/ccde141/4torm/issues" target="_blank" rel="noopener noreferrer" title={t('nav.bugReport')} aria-label={t('nav.bugReport')}>
            <svg className="sidebar__link-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 20h9" /><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
            </svg>
            <span>[{t('nav.bugReport')}]</span>
          </a>
          <a className="sidebar__link" href="https://github.com/ccde141/4torm" target="_blank" rel="noopener noreferrer" title={t('nav.repository')} aria-label={t('nav.repository')}>
            <svg className="sidebar__link-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M9 19c-5 1.5-5-2.5-7-3m14 6v-3.87a3.37 3.37 0 0 0-.94-2.61c3.14-.35 6.44-1.54 6.44-7A5.44 5.44 0 0 0 20 4.77 5.07 5.07 0 0 0 19.91 1S18.73.65 16 2.48a13.38 13.38 0 0 0-7 0C6.27.65 5.09 1 5.09 1A5.07 5.07 0 0 0 5 4.77a5.44 5.44 0 0 0-1.5 3.78c0 5.42 3.3 6.61 6.44 7A3.37 3.37 0 0 0 9 18.13V22" />
            </svg>
            <span>[{t('nav.repository')}]</span>
          </a>
          <a className="sidebar__link" href="https://space.bilibili.com/406091025" target="_blank" rel="noopener noreferrer" title={t('nav.blog')} aria-label={t('nav.blog')}>
            <svg className="sidebar__link-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="10" /><line x1="2" y1="12" x2="22" y2="12" /><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
            </svg>
            <span>[{t('nav.blog')}]</span>
          </a>
        </div>

        <div className="sidebar__footer-logo-box">
          <span className="sidebar__footer-logo-placeholder">By Ccde141</span>
        </div>

        {showBadge && (
          <div className="sidebar__badge">
            {badge!.text.trim() && (
              <div className="sidebar__badge-title">{badge!.text}</div>
            )}
            {badge!.subtitle.trim() && (
              <div className="sidebar__badge-subtitle">{badge!.subtitle}</div>
            )}
          </div>
        )}
      </div>
      </div>
    </aside>
  );
});

export default Sidebar;
