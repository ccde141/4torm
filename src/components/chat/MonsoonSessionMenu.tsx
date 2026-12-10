import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { MONSOON_SESSION_TIERS, type MonsoonSessionTier } from '../../../server/src/shared/monsoon-session-organization';
import { useLocale } from '../../i18n/LocaleContext';
import type { ChatSession } from '../../store/chat';

export interface SessionMenuAnchor {
  id: string;
  trigger: HTMLButtonElement;
  x: number;
  y: number;
}

interface Props {
  id: string;
  anchor: SessionMenuAnchor;
  session: ChatSession;
  onOpenChange(open: boolean): void;
  setSessionTier(session: ChatSession, tier: MonsoonSessionTier): void;
  branchSession(session: ChatSession): void;
  deleteSession(session: ChatSession): void;
}

export function MonsoonSessionMenu({ id, anchor, session, onOpenChange, setSessionTier, branchSession, deleteSession }: Props) {
  const { t } = useLocale();
  const popup = useRef<HTMLDivElement>(null);
  const [tierAnchor, setTierAnchor] = useState<SessionMenuAnchor | null>(null);
  const tiers = tierAnchor === anchor;
  const showTiers = (value: boolean) => setTierAnchor(value ? anchor : null);
  const tier = session.tier ?? 'unassigned';
  const dismiss = () => {
    popup.current?.hidePopover();
    anchor.trigger.focus({ preventScroll: true });
  };

  useLayoutEffect(() => {
    const element = popup.current!;
    function position() {
      const width = element.offsetWidth || parseFloat(getComputedStyle(element).width);
      const left = Math.max(6, Math.min(anchor.x, window.innerWidth - width - 6));
      element.style.left = `${left}px`;
      element.style.setProperty('--monsoon-menu-x', left + width / 2 < anchor.x ? '6px' : '-6px');
      if (!element.matches(':popover-open')) element.showPopover({ source: anchor.trigger });
      element.style.top = `${Math.max(6, Math.min(anchor.y, window.innerHeight - element.offsetHeight - 6))}px`;
    }
    position();
    const selected = element.querySelector<HTMLButtonElement>('[aria-checked="true"]') ?? element.querySelector('button');
    selected?.focus({ preventScroll: true });
    const dismissOnWheel = (event: WheelEvent) => {
      if (event.target instanceof Node && !element.contains(event.target)) element.hidePopover();
    };
    const resize = () => { if (element.matches(':popover-open')) position(); };
    window.addEventListener('resize', resize);
    window.addEventListener('wheel', dismissOnWheel, { passive: true });
    return () => {
      window.removeEventListener('resize', resize);
      window.removeEventListener('wheel', dismissOnWheel);
    };
  }, [anchor, tiers]);

  function handleKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Tab') { dismiss(); return; }
    if (event.key === 'Escape' || (event.key === 'ArrowLeft' && tiers)) {
      event.preventDefault();
      event.stopPropagation();
      if (tiers) showTiers(false); else dismiss();
      return;
    }
    const items = [...event.currentTarget.querySelectorAll('button')];
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    let next: number;
    if (event.key === 'ArrowRight' && !tiers && index === 0) {
      event.preventDefault(); showTiers(true); return;
    } else if (event.key === 'ArrowDown') next = (index + 1) % items.length;
    else if (event.key === 'ArrowUp') next = (index + items.length - 1) % items.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    else return;
    event.preventDefault(); items[next]?.focus();
  }

  return createPortal(<div id={id} className="monsoon-session-menu monsoon-anchored-menu" role="menu" ref={popup} popover="auto"
    aria-label={tiers ? t('chat.sidebar.editTier') : t('chat.sidebar.more', { title: session.title })}
    onToggle={event => onOpenChange(event.newState === 'open')} onKeyDown={handleKey}>
    {tiers ? <>
      <button type="button" className="work-control" tabIndex={-1} role="menuitem" onClick={() => showTiers(false)}>
        <span aria-hidden="true">‹</span> {t('chat.sidebar.back')}
      </button>
      <hr />
      {MONSOON_SESSION_TIERS.map(option => <button type="button" className="work-control" key={option} role="menuitemradio" tabIndex={-1}
        aria-checked={tier === option} onClick={() => { dismiss(); if (tier !== option) setSessionTier(session, option); }}>
        {t(`chat.sidebar.tier.${option}`)}{tier === option && <span aria-hidden="true">✓</span>}
      </button>)}
    </> : <>
      <button type="button" role="menuitem" tabIndex={-1} className="work-control" aria-haspopup="menu" onClick={() => showTiers(true)}>
        {t('chat.sidebar.editTier')}<span aria-hidden="true">›</span>
      </button>
      <button type="button" role="menuitem" tabIndex={-1} className="work-control" onClick={() => { dismiss(); branchSession(session); }}>
        {t('chat.sidebar.branch')}
      </button>
      <hr />
      <button type="button" role="menuitem" tabIndex={-1} className="monsoon-session-menu__danger work-control"
        onClick={() => { dismiss(); deleteSession(session); }}>{t('chat.sidebar.delete')}</button>
    </>}
  </div>, document.body);
}
