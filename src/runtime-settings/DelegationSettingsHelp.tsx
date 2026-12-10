import { useEffect, useId, useRef, useState } from 'react';
import { useLocale } from '../i18n/LocaleContext';
import './delegation-settings-help.css';

const sections = ['scope', 'model', 'records'] as const;

export function DelegationSettingsHelp() {
  const { t } = useLocale();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const dismiss = () => panel.current?.hidePopover();
    const onScroll = (event: Event) => {
      if (!(event.target instanceof Node) || event.target.contains(trigger.current)) dismiss();
    };
    window.addEventListener('resize', dismiss);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('resize', dismiss);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open]);

  function position(anchor: HTMLButtonElement) {
    const popup = panel.current;
    if (!popup || popup.matches(':popover-open')) return;
    const rect = anchor.getBoundingClientRect();
    const gutter = 14;
    const gap = 8;
    const width = Math.min(400, window.innerWidth - 2 * gutter);
    const below = window.innerHeight - rect.bottom - gap - gutter;
    const above = rect.top - gap - gutter;
    const opensAbove = below < 260 && above > below;
    popup.style.width = `${width}px`;
    popup.style.left = `${Math.max(gutter, Math.min(rect.right - width, window.innerWidth - width - gutter))}px`;
    popup.style.top = opensAbove ? 'auto' : `${rect.bottom + gap}px`;
    popup.style.bottom = opensAbove ? `${window.innerHeight - rect.top + gap}px` : 'auto';
    popup.style.maxHeight = `${opensAbove ? above : below}px`;
  }

  const title = t('delegation.settings.help.title');
  return <>
    <button ref={trigger} type="button" className="delegation-settings-help__trigger work-control"
      aria-label={title} title={title} aria-expanded={open} aria-haspopup="dialog"
      aria-controls={id} popoverTarget={id} onClick={event => position(event.currentTarget)}>?</button>
    <div ref={panel} id={id} popover="auto" role="dialog" className="delegation-settings-help__panel"
      aria-labelledby={`${id}-title`} onToggle={event => {
        const visible = event.newState === 'open';
        setOpen(visible);
        if (visible) closeButton.current?.focus({ preventScroll: true });
      }}>
      <header>
        <h3 id={`${id}-title`}>{title}</h3>
        <button ref={closeButton} type="button" popoverTarget={id} popoverTargetAction="hide"
          aria-label={t('delegation.settings.help.close')} className="delegation-settings-help__close">
          <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor"
            strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><path d="m4 4 8 8m0-8-8 8" /></svg>
        </button>
      </header>
      <dl>
        {sections.map(section => <div key={section}>
          <dt>{t(`delegation.settings.help.${section}Title`)}</dt>
          <dd>{t(`delegation.settings.help.${section}`)}</dd>
        </div>)}
      </dl>
    </div>
  </>;
}
