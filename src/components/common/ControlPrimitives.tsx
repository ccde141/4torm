import { forwardRef, useId, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type HTMLAttributes, type ReactNode } from 'react';

export type ActionVariant = 'portal' | 'secondary' | 'danger';

export interface ActionButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ActionVariant;
  compact?: boolean;
}

export const ActionButton = forwardRef<HTMLButtonElement, ActionButtonProps>(function ActionButton(
  { variant = 'secondary', compact = false, className = '', type = 'button', ...props },
  ref,
) {
  const base = variant === 'portal'
    ? `ui-portal-btn${compact ? ' ui-portal-btn--sm' : ''}`
    : variant === 'danger'
      ? `ui-btn ui-btn--danger${compact ? ' ui-btn--sm' : ''}`
      : `ui-btn${compact ? ' ui-btn--sm' : ''}`;
  return <button ref={ref} type={type} className={className ? `${base} ${className}` : base} {...props} />;
});

export function WorkspaceButton({ className, children, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  const base = 'chat__workspace-btn work-surface work-control';
  return <button type="button" className={className ? `${base} ${className}` : base} {...props}>
    <span className="chat__workspace-btn-icon" aria-hidden="true">↗</span><span>{children}</span>
  </button>;
}

export interface FilterPillProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  active?: boolean;
  accent?: string;
  dot?: boolean;
}

export const FilterPill = forwardRef<HTMLButtonElement, FilterPillProps>(function FilterPill(
  { active = false, accent, dot = false, className = '', style, type = 'button', children, ...props },
  ref,
) {
  const mergedStyle = accent
    ? ({ ...style, '--pill-accent': accent } as CSSProperties)
    : style;
  return (
    <button
      ref={ref}
      type={type}
      aria-pressed={props['aria-pressed'] ?? active}
      className={`ui-pill${active ? ' is-active' : ''}${className ? ` ${className}` : ''}`}
      style={mergedStyle}
      {...props}
    >
      {dot && <span className="ui-pill__dot" aria-hidden="true" />}
      {children}
    </button>
  );
});

export interface IconTriggerProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  'aria-label': string;
}

export const IconTrigger = forwardRef<HTMLButtonElement, IconTriggerProps>(function IconTrigger(
  { className = '', type = 'button', ...props },
  ref,
) {
  return <button ref={ref} type={type} className={className ? `ui-icon-btn ${className}` : 'ui-icon-btn'} {...props} />;
});

export type OperationalTone = 'idle' | 'working' | 'success' | 'attention' | 'error';

export function StatusBadge({ tone = 'idle', className = '', children }: {
  tone?: OperationalTone;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span className={className ? `ui-status-pill ${className}` : 'ui-status-pill'} data-work-tone={tone}>
      <i className="ui-status-pill__dot" aria-hidden="true" />
      {children}
    </span>
  );
}

export function GroupStatusIcon() {
  return (
    <svg className="work-group-status-icon" width="32" height="32" viewBox="0 0 24 24"
      aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="9" cy="7" r="4" />
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M22 21v-2a4 4 0 0 0-3-3.87M16 3a4 4 0 0 1 0 8" />
    </svg>
  );
}

/** Keep the closing content until the grid track settles, including a mid-flight reversal. */
export function FoldBody({ id, open, keepMounted = false, children }: {
  id: string; open: boolean; keepMounted?: boolean; children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [retained, setRetained] = useState(open);
  useLayoutEffect(() => {
    if (keepMounted) return;
    if (open) { setRetained(true); return; }
    if (!retained) return;
    const collapse = panel.current?.getAnimations?.().find(animation =>
      'transitionProperty' in animation && animation.transitionProperty === 'grid-template-rows');
    if (!collapse) { setRetained(false); return; }
    let current = true;
    const release = () => { if (current) setRetained(false); };
    collapse.finished.then(release, release);
    return () => { current = false; };
  }, [open, retained, keepMounted]);
  return <div ref={panel} id={id} className="ui-fold__panel" data-open={open} inert={!open}>
    <div className="ui-fold__content">{(keepMounted || open || retained) && children}</div>
  </div>;
}

export function CollapsibleFold({ label, open: controlledOpen, defaultOpen = false, onToggle, className = '', children }: {
  label: ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onToggle?: (next: boolean) => void;
  className?: string;
  children: ReactNode;
}) {
  const [uncontrolled, setUncontrolled] = useState(defaultOpen);
  const panelId = useId();
  const isOpen = controlledOpen ?? uncontrolled;
  const toggle = () => {
    const next = !isOpen;
    if (controlledOpen === undefined) setUncontrolled(next);
    onToggle?.(next);
  };
  return (
    <div className={className ? `ui-fold ${className}` : 'ui-fold'} data-open={isOpen}>
      <button type="button" className="ui-fold__trigger" aria-expanded={isOpen} aria-controls={panelId} onClick={toggle}>
        <span>{label}</span>
        <svg className="ui-fold__chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <path d="M4 6l4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <FoldBody id={panelId} open={isOpen} keepMounted>{children}</FoldBody>
    </div>
  );
}

export const FloatingLayer = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(function FloatingLayer(
  { className = '', ...props },
  ref,
) {
  return <div ref={ref} className={className ? `ui-floating ${className}` : 'ui-floating'} {...props} />;
});
