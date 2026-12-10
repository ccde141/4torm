import type { ReactNode } from 'react';
import '../monsoon-reading-rail.css';
import './team-reading.css';

export function TeamReadingFold({ title, count, lead, kind, children, open, onToggle }: {
  title: string; count?: number; lead?: string; kind?: 'report' | 'task' | 'progress' | 'records' | 'settings';
  children?: ReactNode; open?: boolean; onToggle?(open: boolean): void;
}) {
  return <details className="session-team-reading__fold" data-kind={kind} open={open}
    onToggle={event => onToggle?.(event.currentTarget.open)}>
    <summary>
      <span className="session-team-reading__icon" aria-hidden="true" />
      <span className="session-team-reading__label">{title}</span>
      {count !== undefined && <small>{count}</small>}
      <span className="session-team-reading__arrow" aria-hidden="true" />
      {lead && <span className="session-team-reading__lead">{lead}</span>}
    </summary>
    <div className="session-team-reading__body">{children}</div>
  </details>;
}
