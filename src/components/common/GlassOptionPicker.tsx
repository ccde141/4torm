import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import './glass-option-picker.css';

interface Props<Key extends string> {
  label: string;
  value: Key;
  options: readonly { value: Key; label: string; disabled?: boolean }[];
  onChange(value: Key): void;
  disabled?: boolean;
  className?: string;
  invalid?: boolean;
}

function positionPicker(anchor: HTMLButtonElement, panel: HTMLDivElement) {
  const bounds = anchor.getBoundingClientRect();
  const gutter = 12;
  const gap = 6;
  const width = Math.min(Math.max(bounds.width, 208), window.innerWidth - gutter * 2);
  const left = Math.max(gutter, Math.min(bounds.left, window.innerWidth - width - gutter));
  const below = window.innerHeight - bounds.bottom - gap - gutter;
  const above = bounds.top - gap - gutter;
  panel.style.width = `${width}px`;
  panel.style.left = `${left}px`;
  const upwards = below < Math.min(288, panel.scrollHeight) && above > below;
  panel.style.maxHeight = `${Math.max(0, Math.min(288, upwards ? above : below))}px`;
  panel.style.top = upwards ? 'auto' : `${bounds.bottom + gap}px`;
  panel.style.bottom = upwards ? `${window.innerHeight - bounds.top + gap}px` : 'auto';
  panel.dataset.above = String(upwards);
}

/** A select-only combobox with native top-layer placement and outside dismissal. */
export function GlassOptionPicker<Key extends string>({ label, value, options, onChange, disabled, className, invalid }: Props<Key>) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const selected = options.findIndex(option => option.value === value);
  const enabled = options.flatMap((option, index) => option.disabled ? [] : [index]);
  const activeIndex = enabled.includes(active) ? active : enabled[0];
  const unavailable = disabled || !enabled.length;

  function dismiss() {
    panel.current?.hidePopover();
    setOpen(false);
  }

  function show(index: number) {
    const anchor = trigger.current;
    const popup = panel.current;
    if (unavailable || !anchor || !popup || popup.matches(':popover-open')) return;
    anchor.focus({ preventScroll: true });
    popup.showPopover({ source: anchor });
    positionPicker(anchor, popup);
    setActive(index);
    setOpen(true);
  }

  function choose(index: number) {
    const option = options[index];
    if (!option || option.disabled || unavailable || !panel.current?.matches(':popover-open')) return;
    dismiss();
    trigger.current?.focus({ preventScroll: true });
    if (option.value !== value) onChange(option.value);
  }

  function handleKeys(event: KeyboardEvent<HTMLButtonElement>) {
    const { key } = event;
    if (unavailable) return;
    const activate = key === 'Enter' || key === ' ';
    if (activate) {
      event.preventDefault();
      if (event.repeat) return;
    }
    if (!panel.current?.matches(':popover-open')) {
      if (activate || key === 'ArrowDown' || key === 'ArrowUp') {
        event.preventDefault();
        show(enabled.includes(selected) ? selected : enabled[key === 'ArrowUp' ? enabled.length - 1 : 0]);
      }
      return;
    }
    if (key === 'Tab') { dismiss(); return; }
    const position = enabled.indexOf(activeIndex);
    switch (key) {
      case 'ArrowDown': setActive(enabled[Math.min(enabled.length - 1, position + 1)]); break;
      case 'ArrowUp': setActive(enabled[Math.max(0, position - 1)]); break;
      case 'Home': setActive(enabled[0]); break;
      case 'End': setActive(enabled[enabled.length - 1]); break;
      case 'Enter': case ' ': choose(activeIndex); break;
      // Let the browser close the topmost popover without consuming the parent's close watcher.
      case 'Escape': event.stopPropagation(); return;
      default: return;
    }
    event.preventDefault();
  }

  useLayoutEffect(() => {
    const popup = panel.current;
    const row = popup?.querySelector('[data-active=true]');
    if (!open || !popup || !row) return;
    const bounds = popup.getBoundingClientRect();
    const item = row.getBoundingClientRect();
    if (item.top < bounds.top) popup.scrollTop -= bounds.top - item.top;
    else if (item.bottom > bounds.bottom) popup.scrollTop += item.bottom - bounds.bottom;
  }, [activeIndex, open]);

  useEffect(() => {
    if (!open) return;
    const reposition = () => {
      if (trigger.current && panel.current?.matches(':popover-open')) positionPicker(trigger.current, panel.current);
    };
    const onScroll = (event: Event) => {
      const anchor = trigger.current;
      const target = event.target;
      if (!anchor || !(target instanceof Node) || !target.contains(anchor)) return;
      const bounds = anchor.getBoundingClientRect();
      const clip = target instanceof Element && target !== document.scrollingElement
        ? target.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
      if (bounds.bottom <= Math.max(0, clip.top) || bounds.top >= Math.min(window.innerHeight, clip.bottom)) dismiss();
      else reposition();
    };
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (unavailable) panel.current?.hidePopover();
  }, [unavailable]);

  return <div className={className ? `ui-glass-picker ${className}` : 'ui-glass-picker'}>
    <button ref={trigger} type="button" role="combobox" className="ui-glass-picker__trigger work-control"
      aria-label={label} aria-describedby={`${id}-value`} aria-expanded={open} aria-controls={id}
      aria-invalid={invalid || undefined}
      aria-activedescendant={open && activeIndex !== undefined ? `${id}-${activeIndex}` : undefined}
      popoverTarget={id} disabled={unavailable}
      onClick={event => {
        event.preventDefault();
        if (panel.current?.matches(':popover-open')) dismiss(); else show(enabled.includes(selected) ? selected : enabled[0]);
      }} onKeyDown={handleKeys} onBlur={event => {
        if (event.relatedTarget && !panel.current?.contains(event.relatedTarget)) dismiss();
      }}>
      <span id={`${id}-value`} title={options[selected]?.label}>{options[selected]?.label ?? label}</span>
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4.5 6.5 3.5 3.5 3.5-3.5" /></svg>
    </button>
    <div ref={panel} id={id} className="ui-glass-picker__list" popover="auto" role="listbox" aria-label={label}
      onToggle={event => setOpen(event.newState === 'open')}>
      <div className="ui-glass-picker__options" role="presentation">
        {options.map((option, index) => <div key={option.value} id={`${id}-${index}`} role="option"
          className="ui-glass-picker__option" aria-selected={option.value === value} aria-disabled={option.disabled || undefined}
          data-active={index === activeIndex} onMouseDown={event => event.preventDefault()}
          onMouseMove={() => { if (!option.disabled) setActive(index); }} onClick={() => choose(index)}>
          <span>{option.label}</span>
          {option.value === value && <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3.8 8 2.8 2.8 5.6-5.6" /></svg>}
        </div>)}
      </div>
    </div>
  </div>;
}
