import { useEffect, useState } from 'react';
import { Position, type NodeProps } from '@xyflow/react';
import { NodeFace, NodeHeading, NodePort, NodeConversationAction } from '../canvas/nodes/NodePresentation';
import { useLocale } from '../../../i18n/LocaleContext';
import type { WorkflowNode } from '../../types';
import type { ExecutionPhase } from '../hooks/execution-phase';
import type { WorkflowNodeStatus } from '../hooks/useWorkflowNodeStatus';
import { completionFeedbackRemaining, runtimeNodeAction, runtimeNodeAttention, runtimeNodeClasses,
  type RuntimeNodeIdentity } from './runtime-node-presentation';

interface RuntimeNodeData extends RuntimeNodeIdentity {
  node: WorkflowNode;
  status?: WorkflowNodeStatus;
  live: boolean;
  phase?: ExecutionPhase;
  participantCount?: number;
}

/** Runtime nodes use the run snapshot and scoped status, never the editable graph's globals. */
export function RuntimeWorkflowNode({ data, selected }: NodeProps) {
  const { node, status, live, phase, participantCount, ...identity } = data as unknown as RuntimeNodeData;
  const { t, locale } = useLocale();
  const zh = locale === 'zh-CN';
  const showCompletion = useCompletionFeedback(status);
  const action = runtimeNodeAction(node, identity, live, status);
  const attention = runtimeNodeAttention(node.type, status, live, zh);
  const open = (event: React.MouseEvent) => {
    event.stopPropagation();
    if (action) window.dispatchEvent(new CustomEvent(action.eventName, { detail: action.detail }));
  };
  return <div className={runtimeNodeClasses(node.type, !!selected, status, showCompletion, phase)}>
    {node.type !== 'entry' && node.type !== 'note' && <NodePort type="target" position={Position.Left} className="tw-handle" />}
    <NodeFace>
      <NodeHeading type={node.type} label={node.label} />
      {node.type === 'meeting' && Boolean(participantCount) && <div className="tw-node__sub">{t('tradewind.canvas.meeting.participants', { count: participantCount! })}</div>}
      {node.type === 'note' && typeof node.config.content === 'string' && <div className="tw-node__sub">{node.config.content}</div>}
      {node.memo && <div className="tw-node__memo">{node.memo}</div>}
      {node.type === 'output' ? <OutputState phase={phase} /> : attention &&
        <div className={`tw-runtime-state tw-runtime-state--${attention.tone}`}>{attention.label}</div>}
      {(node.type === 'agent' || node.type === 'meeting') &&
        <NodeConversationAction available={Boolean(action)} onClick={open}
          workflowId={identity.workflowId} executionId={identity.executionId} nodeId={node.id} />}
      {node.type === 'human-gate' && action && <button type="button" className="nodrag nopan tw-node__gate-action"
        onClick={open} title={t('tradewind.canvas.gate.reviewHint')}>
        <span>{t('tradewind.canvas.gate.review')}</span><span className="tw-node__action-arrow" aria-hidden="true">↗</span>
      </button>}
    </NodeFace>
    {node.type !== 'output' && <NodePort type="source" position={Position.Right} className="tw-handle" />}
  </div>;
}

function useCompletionFeedback(status?: WorkflowNodeStatus): boolean {
  const [visible, setVisible] = useState(false);
  const outcome = status?.terminalOutcome;
  const completedAt = status?.completedAt;
  useEffect(() => {
    const remaining = completionFeedbackRemaining({ busy: false, envelopePending: false, terminalOutcome: outcome, completedAt }, Date.now());
    setVisible(remaining > 0);
    if (remaining <= 0) return;
    const timer = setTimeout(() => setVisible(false), remaining);
    return () => clearTimeout(timer);
  }, [outcome, completedAt]);
  return visible;
}

function OutputState({ phase }: { phase?: ExecutionPhase }) {
  const { t } = useLocale();
  const complete = phase === 'completed';
  const missed = phase === 'stopped' || phase === 'failed' || phase === 'interrupted';
  const text = complete ? t('tradewind.canvas.output.reached') : missed ? t('tradewind.canvas.output.missed')
    : phase === 'running' ? t('tradewind.canvas.output.waiting') : t('tradewind.canvas.output.endpoint');
  return <div className={`tw-node__state-line tw-node__state-line--${complete ? 'complete' : missed ? 'missed' : 'idle'}`}>
    <span className="tw-node__state-dot" /><span>{text}</span>
  </div>;
}
