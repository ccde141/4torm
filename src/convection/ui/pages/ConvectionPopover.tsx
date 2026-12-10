import { useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import '../../../components/chat/monsoon-toolbar.css';
import './convection-meeting-controls.css';

interface Props {
  label: string;
  trigger?: ReactNode;
  open: boolean;
  onOpenChange(open: boolean): void;
  children: ReactNode;
  disabled?: boolean;
  above?: boolean;
  typing?: boolean;
  preferredWidth?: string;
  pinnedTo?: RefObject<HTMLElement | null>;
}

/** Keep the anchored panel on-screen even when the chair drawer narrows the main column. */
export function ConvectionPopover({ label, trigger, open, onOpenChange, disabled, above, typing, preferredWidth, pinnedTo, children }: Props) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const change = useRef(onOpenChange);
  useLayoutEffect(() => { change.current = onOpenChange; }, [onOpenChange]);
  useLayoutEffect(() => {
    const popup = panel.current;
    const anchor = button.current;
    if (!open || !popup || !anchor) return;
    popup.showPopover({ source: anchor });
    const conversation = anchor.closest('.conv__main');
    const otherToolbar = conversation?.querySelector(above ? '.conv-meeting__header' : '.conv-meeting__tools');
    const position = () => {
      const rect = (pinnedTo?.current ?? anchor).getBoundingClientRect();
      const bounds = conversation?.getBoundingClientRect();
      const fitsColumn = bounds && bounds.width >= 250;
      const leftEdge = fitsColumn ? Math.max(8, bounds.left + 8) : 8;
      const rightEdge = fitsColumn ? Math.min(window.innerWidth - 8, bounds.right - 8) : window.innerWidth - 8;
      popup.style.setProperty('--conv-anchor-space', (rightEdge - leftEdge) + 'px');
      const other = otherToolbar?.getBoundingClientRect();
      const limit = above ? Math.max(0, other?.bottom ?? 0) : Math.min(window.innerHeight, other?.top ?? window.innerHeight);
      const space = above ? rect.top - limit : limit - rect.bottom;
      popup.style.maxHeight = Math.max(80, space - 16) + 'px';
      popup.style.left = Math.max(leftEdge, Math.min(rect.left, rightEdge - popup.offsetWidth)) + 'px';
      popup.style.top = (above ? rect.top - popup.offsetHeight - 8 : rect.bottom + 8) + 'px';
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(popup);
    observer.observe(anchor);
    if (pinnedTo?.current) observer.observe(pinnedTo.current);
    if (conversation) observer.observe(conversation);
    if (otherToolbar) observer.observe(otherToolbar);
    const outside = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || popup.contains(event.target) || anchor.contains(event.target)) return;
      if (typing && event.target instanceof HTMLTextAreaElement && event.target.closest('.conv__main')) return;
      change.current(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (pinnedTo && document.activeElement !== anchor && !popup.contains(document.activeElement)) return;
      event.preventDefault();
      change.current(false);
      anchor.focus({ preventScroll: true });
    };
    if (!pinnedTo) document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => {
      observer.disconnect();
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
      popup.hidePopover();
    };
  }, [open, above, typing, pinnedTo]);

  return <>
    <button ref={button} type="button"
      className={`work-surface work-control conv-meeting__trigger${pinnedTo ? ' conv-meeting__progress-trigger' : ''}`}
      disabled={disabled} aria-expanded={open} aria-controls={id} aria-haspopup={pinnedTo ? undefined : 'dialog'}
      aria-label={pinnedTo ? label : undefined} title={pinnedTo ? label : undefined}
      onClick={() => onOpenChange(!open)}>{trigger ?? label}</button>
    <div ref={panel} id={id} popover="manual" role={pinnedTo ? 'region' : 'dialog'} aria-label={label} inert={!open}
      className="floating-surface monsoon-anchored-menu conv-meeting__popover" data-above={above || undefined}
      style={{ maxWidth: preferredWidth }}>
      {children}
    </div>
  </>;
}
