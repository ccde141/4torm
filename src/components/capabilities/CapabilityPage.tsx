import type { ReactNode } from 'react';

export function CapabilityPage({ className = '', children }: { className?: string; children: ReactNode }) {
  return <div className={`capability-page glass-panel-backing ${className}`}>
    <div className="capability-page__scroll">{children}</div>
  </div>;
}
