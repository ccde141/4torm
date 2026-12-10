import type { CSSProperties } from 'react';

export const leftPanelStyle: CSSProperties = {
  width: '100%',
  display: 'flex',
  flexDirection: 'column',
  padding: 'var(--space-4)',
  overflowY: 'auto',
};

export const sectionLabel: CSSProperties = {
  fontSize: 'var(--text-xs)',
  fontWeight: 'var(--font-semibold)',
  color: 'var(--glass-text-muted)',
  textShadow: 'var(--glass-small-text-shadow)',
  textTransform: 'uppercase',
  letterSpacing: '0.07em',
  marginBottom: 'var(--space-2)',
};

export const agentBtn: CSSProperties = {
  padding: '6px 12px',
  borderRadius: 'var(--border-radius-full)',
  fontSize: 'var(--text-xs)',
  cursor: 'pointer',
  textAlign: 'left',
};

export const emptyCenter: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  height: '100%',
};
