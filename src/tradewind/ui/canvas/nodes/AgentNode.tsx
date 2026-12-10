/**
 * Agent 节点 — 工作节点（琥珀色主色调）
 */
import { useEffect, useRef, useState } from 'react';
import { Position, NodeResizer, type NodeProps } from '@xyflow/react';
import { NodeFace, NodeHeading, NodePort, NodeConversationAction } from './NodePresentation';
import { nodeMinimumSize } from '../node-size';
import { subscribe, unsubscribe } from '../../stream/unified-client';
import { feedbackFromNodeEvent, type NodeTerminalOutcome } from '../node-feedback';

export function AgentNode({ id, data, selected }: NodeProps) {
  const label = (data as any)?.label ?? 'Agent';
  const memo = (data as any)?.memo ?? '';
  const running = !!(window as any).__tw_running;
  const workflowId = typeof data.workflowId === 'string' ? data.workflowId : null;
  const executionId = typeof data.executionId === 'string' ? data.executionId : null;

  const [status, setStatus] = useState({ busy: false, envelopePending: false });
  // 正常完成由明确的 SSE 终态触发绿色反馈；停止和错误保留红色终态。
  const [justDone, setJustDone] = useState(false);
  const [terminal, setTerminal] = useState<Exclude<NodeTerminalOutcome, 'completed'> | null>(null);
  const prevBusyRef = useRef(false);
  useEffect(() => {
    const update = () => {
      const all = (window as any).__tw_node_status || {};
      const nextBusy = Boolean(all[id]?.busy);
      if (nextBusy && !prevBusyRef.current) {
        setJustDone(false);
        setTerminal(null);
      }
      prevBusyRef.current = nextBusy;
      setStatus({ busy: nextBusy, envelopePending: Boolean(all[id]?.envelopePending) });
    };
    update();
    window.addEventListener('tw-node-status', update);
    return () => window.removeEventListener('tw-node-status', update);
  }, [id]);

  useEffect(() => {
    const handleEvent = (event: { nodeId?: string; type?: string; outcome?: NodeTerminalOutcome }) => {
      const feedback = feedbackFromNodeEvent(event, id, { workflowId, executionId });
      if (feedback === 'completed') setJustDone(true);
      if (feedback === 'stopped' || feedback === 'error') {
        setJustDone(false);
        setTerminal(feedback);
      }
    };
    subscribe(id, handleEvent);
    return () => unsubscribe(id, handleEvent);
  }, [id, workflowId, executionId]);

  const openChat = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!running) return;
    window.dispatchEvent(new CustomEvent('tw-open-chat', { detail: { nodeId: id, label } }));
  };

  const cls = [
    'tw-node', 'tw-node--agent',
    selected ? 'tw-node--selected' : '',
    status.busy ? 'tw-node--busy' : '',
    status.envelopePending ? 'tw-node--envelope' : '',
    justDone ? 'tw-node--just-done' : '',
    terminal === 'stopped' ? 'tw-node--stopped' : '',
    terminal === 'error' ? 'tw-node--failed' : '',
  ].filter(Boolean).join(' ');

  return (
    <div className={cls} onAnimationEnd={(e) => { if (e.animationName === 'tw-node-done-pop') setJustDone(false); }}>
      <NodeResizer isVisible={!!selected} {...nodeMinimumSize('agent')} />
      <NodePort type="target" position={Position.Left} className="tw-handle" />
      <NodeFace>
        <NodeHeading type="agent" label={label} />
        {memo && <div className="tw-node__memo">{memo}</div>}
        <NodeConversationAction available={running} onClick={openChat}
          workflowId={workflowId} executionId={executionId} nodeId={id} />
      </NodeFace>
      <NodePort type="source" position={Position.Right} className="tw-handle" />
    </div>
  );
}
