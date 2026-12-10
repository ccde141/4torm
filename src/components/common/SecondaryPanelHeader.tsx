import type { ReactNode } from 'react';
import '../../styles/components/secondary-panel.css';

interface SecondaryPanelHeaderProps {
  title: string;
  context?: string;
  titleId?: string;
  leading?: ReactNode;
  actions?: ReactNode;
  closeLabel: string;
  onClose(): void;
}

export function SecondaryPanelHeader({
  title, context, titleId, leading, actions, closeLabel, onClose,
}: SecondaryPanelHeaderProps) {
  return <header className="secondary-panel__header">
    {leading}
    <div className="secondary-panel__identity">
      {context && <p className="secondary-panel__context" title={context}>{context}</p>}
      <h2 id={titleId} className="secondary-panel__title" title={title}>{title}</h2>
    </div>
    <div className="secondary-panel__actions">
      {actions}
      <button type="button" className="secondary-panel__close work-control"
        aria-label={closeLabel} title={closeLabel} onClick={onClose}>
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="1.75" strokeLinecap="round"><path d="m6 6 12 12M18 6 6 18" /></svg>
      </button>
    </div>
  </header>;
}
