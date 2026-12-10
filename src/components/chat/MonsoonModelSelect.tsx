import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

interface Props<Key extends string> {
  options: readonly { key: Key; label: string; description?: string }[];
  value: Key;
  label: string;
  disabled?: boolean;
  disabledReason?: string;
  onChange(value: Key): void;
}

export function MonsoonModelSelect({ models, ...props }: Omit<Props<string>, 'options'> & { models: Props<string>['options'] }) {
  return <MonsoonToolbarSelect options={models} {...props} />;
}

/** Native popover supplies outside dismissal and a top layer above scroll containers. */
export function MonsoonToolbarSelect<Key extends string>({ options, value, label, disabled, disabledReason, onChange }: Props<Key>) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const selected = options.find(option => option.key === value);
  const dismiss = (restoreFocus = false) => {
    panel.current?.hidePopover();
    if (restoreFocus) trigger.current?.focus();
  };
  const show = () => {
    if (disabled) return;
    const button = trigger.current;
    const popup = panel.current;
    if (!button || !popup) return;
    const rect = button.getBoundingClientRect();
    const width = Math.min(Math.max(rect.width, 360), window.innerWidth - 24);
    const below = window.innerHeight - rect.bottom - 20;
    const above = rect.top - 20;
    const upwards = below < 160 && above > below;
    popup.style.width = `${width}px`;
    popup.style.left = `${Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12))}px`;
    popup.style.maxHeight = `${Math.max(40, Math.min(420, upwards ? above : below))}px`;
    popup.style.top = upwards ? 'auto' : `${rect.bottom + 8}px`;
    popup.style.bottom = upwards ? `${window.innerHeight - rect.top + 8}px` : 'auto';
    popup.style.setProperty('--monsoon-menu-y', upwards ? '6px' : '-6px');
    popup.showPopover({ source: button });
    const options = [...popup.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    const option = options.find(option => option.getAttribute('aria-selected') === 'true') ?? options[0];
    option?.focus({ preventScroll: true });
    option?.scrollIntoView({ block: 'nearest' });
  };
  useEffect(() => {
    const hide = () => panel.current?.hidePopover();
    const scroll = (event: Event) => {
      // Streaming scrolls the sibling message list without moving this trigger.
      // Only a scrolling ancestor can invalidate the popup's anchored position.
      const target = event.target;
      const button = trigger.current;
      if (button && target instanceof Node && target.contains(button)) hide();
    };
    window.addEventListener('resize', hide);
    window.addEventListener('scroll', scroll, true);
    return () => {
      window.removeEventListener('resize', hide);
      window.removeEventListener('scroll', scroll, true);
    };
  }, []);
  useEffect(() => { if (disabled) panel.current?.hidePopover(); }, [disabled]);
  return <>
    <button ref={trigger} type="button" className="monsoon-model-control monsoon-model-trigger work-surface work-control"
      aria-label={selected ? `${label} · ${selected.label}` : label}
      aria-haspopup="listbox" aria-expanded={open} aria-controls={id} popoverTarget={id}
      aria-disabled={disabled || undefined}
      title={disabledReason ?? selected?.description ?? selected?.label ?? value}
      onClick={event => {
        event.preventDefault();
        if (panel.current?.matches(':popover-open')) dismiss(); else show();
      }}
      onKeyDown={event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault(); show();
        }
      }}>
      <span className="monsoon-model-label">{selected?.label || value || label}</span>
      <svg className="monsoon-model-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>
    </button>
    {createPortal(<div ref={panel} id={id} popover="auto"
      className="monsoon-model-popup monsoon-anchored-menu" role="listbox" aria-label={label}
      onToggle={event => setOpen(event.newState === 'open')}
      onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); dismiss(true); return; }
        if (event.key === 'Tab') { dismiss(true); return; }
        const options = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]')];
        const index = options.indexOf(document.activeElement as HTMLButtonElement);
        let next: number;
        if (event.key === 'ArrowDown') next = (index + 1) % options.length;
        else if (event.key === 'ArrowUp') next = (index - 1 + options.length) % options.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = options.length - 1;
        else return;
        event.preventDefault(); options[next]?.focus();
      }}>
      {options.map((option, index) => <button key={option.key} type="button" role="option"
        aria-selected={option.key === value} tabIndex={-1} className="monsoon-model-option work-control"
        aria-labelledby={`${id}-${index}-label`}
        aria-describedby={option.description ? `${id}-${index}-description` : undefined}
        onClick={() => { if (!disabled) { dismiss(true); onChange(option.key); } }}>
        <span><span id={`${id}-${index}-label`}>{option.label}</span>{option.description &&
          <small id={`${id}-${index}-description`} className="monsoon-select-description">{option.description}</small>}</span>
        <span aria-hidden="true">{option.key === value ? '✓' : ''}</span>
      </button>)}
    </div>, document.body)}
  </>;
}
