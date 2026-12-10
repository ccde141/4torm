import type { ComponentProps, MouseEvent, ReactNode } from 'react';
import { Handle } from '@xyflow/react';
import { useLocale } from '../../../../i18n/LocaleContext';
import type { MessageKey } from '../../../../i18n/locale';
import ComposerDraftLabel from '../../../../components/common/ComposerDraftLabel';
import { useComposerDraftPresence } from '../../workspace/composer-drafts';

const kinds: Record<string, MessageKey> = {
  entry: 'tradewind.canvas.node.entry', output: 'tradewind.canvas.node.output',
  agent: 'tradewind.canvas.kind.agent', meeting: 'tradewind.canvas.kind.meeting',
  note: 'tradewind.canvas.kind.note', 'human-gate': 'tradewind.canvas.kind.gate',
};

export function NodeIcon({ type }: { type: string }) {
  const marks: Record<string, ReactNode> = {
    entry: <path d="m6 3 12 9-12 9Z" />,
    output: <rect x="5" y="5" width="14" height="14" rx="1" />,
    agent: <path d="m13 2-9 12h7l-1 8 10-13h-8Z" />,
    meeting: <><circle cx="9" cy="7" r="3" /><path d="M3 21v-3a6 6 0 0 1 12 0v3M16 4a3 3 0 0 1 0 6M17 13a5 5 0 0 1 4 5v3" /></>,
    'human-gate': <path d="m12 2 10 10-10 10L2 12Z" />,
    note: <><path d="M14 2H5v20h14V7Zm0 0v5h5M8 11h8M8 15h8M8 19h5" /></>,
  };
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{marks[type] ?? marks.agent}</svg>;
}

export function NodeHeading({ type, label }: { type: string; label: string }) {
  const { t } = useLocale();
  return <div className="tw-node__heading">
    <span className="tw-node__icon"><NodeIcon type={type} /></span>
    <div className="tw-node__identity">
      <span className="tw-node__kind">{t(kinds[type] ?? kinds.agent)}</span>
      <div className="tw-node__label">{label}</div>
    </div>
  </div>;
}

export function NodeFace({ children }: { children: ReactNode }) {
  return <div className="tw-node__face">{children}</div>;
}

export function NodeConversationAction({ available, onClick, workflowId, executionId, nodeId }: {
  available: boolean; onClick(event: MouseEvent<HTMLButtonElement>): void;
  workflowId?: string | null; executionId?: string | null; nodeId?: string;
}) {
  const { t } = useLocale();
  const hasDraft = useComposerDraftPresence(executionId ? workflowId ?? '' : '', executionId ?? undefined, nodeId);
  return <button type="button" disabled={!available} onClick={onClick}
    className={`nodrag nopan tw-node__chat-btn tw-node__chat-btn--${available ? 'active' : 'idle'}`}
    title={!available ? t('tradewind.canvas.agent.startFirst') : undefined}>
    <span>{t(available ? 'tradewind.canvas.node.viewConversation' : 'tradewind.canvas.node.view')}</span>
    {hasDraft && <ComposerDraftLabel />}
    <span className="tw-node__action-arrow" aria-hidden="true">↗</span>
  </button>;
}

/** Port emphasis is local to the displayed graph; it never changes persisted edges. */
export function NodePort(props: ComponentProps<typeof Handle>) {
  function trace(event: React.PointerEvent, enabled: boolean) {
    const element = event.currentTarget;
    const root = element.closest('.tw-canvas, .tw-runtime-canvas');
    const nodeId = element.closest<HTMLElement>('.react-flow__node')?.dataset.id;
    root?.querySelectorAll<SVGGElement>('.tw-route').forEach(edge => {
      const related = edge.dataset[props.type === 'source' ? 'source' : 'target'] === nodeId;
      edge.classList.toggle('tw-route--traced', enabled && related);
    });
  }
  return <Handle {...props} className="tw-handle" onPointerEnter={event => trace(event, true)}
    onPointerLeave={event => trace(event, false)} />;
}
