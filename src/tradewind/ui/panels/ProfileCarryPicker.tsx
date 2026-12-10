import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useLocale } from '../../../i18n/LocaleContext';
import type { AutoProfile } from '../profile-client';
import './profile-carry-picker.css';

type CarryOver = AutoProfile['carryOver'];
const OPTIONS = ['accumulate', 'reset', 'summary'] as const satisfies readonly CarryOver[];

interface ProfileCarryPickerProps {
  value: CarryOver;
  visible: boolean;
  onChange(value: CarryOver): void;
}

function positionPicker(panel: HTMLDivElement, anchor: HTMLButtonElement) {
  const rect = anchor.getBoundingClientRect();
  const gutter = 12;
  const gap = 6;
  const width = Math.min(rect.width, window.innerWidth - gutter * 2);
  const below = window.innerHeight - rect.bottom - gap - gutter;
  const above = rect.top - gap - gutter;
  const aboveAnchor = below < 196 && above > below;
  panel.style.width = `${width}px`;
  panel.style.left = `${Math.max(gutter, Math.min(rect.left, window.innerWidth - width - gutter))}px`;
  panel.style.top = aboveAnchor ? 'auto' : `${rect.bottom + gap}px`;
  panel.style.bottom = aboveAnchor ? `${window.innerHeight - rect.top + gap}px` : 'auto';
  panel.style.maxHeight = `${aboveAnchor ? above : below}px`;
}

export function ProfileCarryPicker({ value, visible, onChange }: ProfileCarryPickerProps) {
  const { t } = useLocale();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const selected = Math.max(0, OPTIONS.indexOf(value));
  const options = OPTIONS.map((option) => {
    const [label, description] = t(`tradewind.profile.${option}`).split(' · ', 2);
    return { value: option, label, description };
  });

  useEffect(() => {
    if (!open) return;
    const hide = () => popup.current?.hidePopover();
    const onScroll = (event: Event) => {
      const anchor = trigger.current;
      if (anchor && event.target instanceof Node && event.target.contains(anchor)) hide();
    };
    window.addEventListener('resize', hide);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('resize', hide);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!visible) popup.current?.hidePopover();
  }, [visible]);

  useLayoutEffect(() => {
    if (open) popup.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);

  function show() {
    const anchor = trigger.current;
    const panel = popup.current;
    if (!visible || !anchor || !panel || panel.matches(':popover-open')) return;
    positionPicker(panel, anchor);
    setActive(selected);
    panel.showPopover({ source: anchor });
  }

  function choose(next: CarryOver) {
    if (!visible || !popup.current?.matches(':popover-open')) return;
    popup.current.hidePopover();
    trigger.current?.focus({ preventScroll: true });
    onChange(next);
  }

  function handleKeys(event: KeyboardEvent<HTMLButtonElement>) {
    if (!popup.current?.matches(':popover-open')) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        show();
      }
      return;
    }
    switch (event.key) {
      case 'ArrowDown': setActive(index => Math.min(OPTIONS.length - 1, index + 1)); break;
      case 'ArrowUp': setActive(index => Math.max(0, index - 1)); break;
      case 'Home': setActive(0); break;
      case 'End': setActive(OPTIONS.length - 1); break;
      case 'Enter':
      case ' ': choose(OPTIONS[active]); break;
      case 'Escape': event.stopPropagation(); popup.current.hidePopover(); break;
      case 'Tab': popup.current.hidePopover(); return;
      default: return;
    }
    event.preventDefault();
  }

  return <div className="tw-profile__field">
    <span id={`${id}-label`}>{t('tradewind.profile.carryOver')}</span>
    <button type="button" ref={trigger} role="combobox" className="tw-profile-carry__trigger work-control"
      aria-labelledby={`${id}-label ${id}-value`} aria-describedby={`${id}-hint`}
      aria-expanded={open} aria-controls={id} aria-haspopup="listbox"
      aria-activedescendant={open ? `${id}-option-${active}` : undefined}
      onBlur={() => popup.current?.hidePopover()}
      onClick={() => popup.current?.matches(':popover-open') ? popup.current.hidePopover() : show()}
      onKeyDown={handleKeys}>
      <span id={`${id}-value`}>{options[selected].label}</span>
      <svg className="tw-profile-carry__chevron" viewBox="0 0 16 16" aria-hidden="true">
        <path d="m4 6 4 4 4-4" />
      </svg>
    </button>
    <div ref={popup} id={id} popover="auto" role="listbox" aria-labelledby={`${id}-label`}
      className="tw-profile-carry__popup" onToggle={event => setOpen(event.newState === 'open')}>
      {options.map((option, index) => <div role="option" key={option.value} id={`${id}-option-${index}`}
        className="tw-profile-carry__option" aria-selected={option.value === value}
        aria-labelledby={`${id}-label-${index}`} aria-describedby={option.description ? `${id}-description-${index}` : undefined}
        data-active={index === active}
        onMouseDown={event => event.preventDefault()}
        onClick={() => choose(option.value)}>
        <span>
          <span id={`${id}-label-${index}`}>{option.label}</span>
          {option.description && <small id={`${id}-description-${index}`}>{option.description}</small>}
        </span>
        {option.value === value && <svg className="tw-profile-carry__check" viewBox="0 0 16 16" aria-hidden="true">
          <path d="m3.5 8.5 3 3 6-7" />
        </svg>}
      </div>)}
    </div>
    <small className="tw-profile__hint" id={`${id}-hint`}>{t('tradewind.profile.carryHint')}</small>
  </div>;
}
