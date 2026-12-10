import { useEffect, useId, useRef, useState } from 'react';
import { useLocale } from '../../../i18n/LocaleContext';
import { CloseIcon } from '../CloseIcon';

export function CoordinatorHelp() {
  const { t } = useLocale();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const hide = () => panel.current?.hidePopover();
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && event.target.contains(trigger.current)) hide();
    };
    window.addEventListener('resize', hide);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('resize', hide);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open]);

  function position(anchor: HTMLButtonElement) {
    const popup = panel.current;
    if (!popup || popup.matches(':popover-open')) return;
    const rect = anchor.getBoundingClientRect();
    const gutter = 16;
    const gap = 10;
    const width = Math.min(360, window.innerWidth - 2 * gutter);
    const below = window.innerHeight - rect.bottom - gap - gutter;
    const above = rect.top - gap - gutter;
    const upwards = below < 150 && above > below;
    popup.style.width = `${width}px`;
    const left = Math.min(rect.right - width, window.innerWidth - width - gutter);
    popup.style.left = `${Math.max(gutter, left)}px`;
    popup.style.top = upwards ? 'auto' : `${rect.bottom + gap}px`;
    popup.style.bottom = upwards ? `${window.innerHeight - rect.top + gap}px` : 'auto';
    popup.style.maxHeight = `${Math.max(0, upwards ? above : below)}px`;
  }

  const label = t('tradewind.overview.coordinatorHelp');
  return <>
    <button ref={trigger} type="button" className="tw-overview__coordinator-help work-control"
      aria-label={label} title={label} aria-haspopup="dialog" aria-controls={id} aria-expanded={open}
      popoverTarget={id} onClick={event => position(event.currentTarget)}>?</button>
    <div ref={panel} id={id} popover="auto" role="dialog" className="tw-overview__help-panel"
      aria-labelledby={`${id}-title`} onToggle={event => {
        const visible = event.newState === 'open';
        setOpen(visible);
        if (visible) closeButton.current?.focus({ preventScroll: true });
      }}>
      <header>
        <h3 id={`${id}-title`}>{label}</h3>
        <button ref={closeButton} type="button" aria-label={t('tradewind.overview.closeHelp')}
          onClick={() => {
            panel.current?.hidePopover();
            trigger.current?.focus({ preventScroll: true });
          }}><CloseIcon /></button>
      </header>
      <p>{t('tradewind.overview.coordinatorHelpBody')}</p>
    </div>
  </>;
}
