/**
 * Output 节点 — 工作流终点（绿色圆角小方块）
 */
import { Position, NodeResizer, type NodeProps } from '@xyflow/react';
import { NodeFace, NodeHeading, NodePort } from './NodePresentation';
import type { ExecutionPhase } from '../../hooks/execution-phase';
import { useLocale } from '../../../../i18n/LocaleContext';

export function OutputNode({ data, selected }: NodeProps) {
  const { t } = useLocale();
  const memo = (data as any)?.memo ?? '';
  const runtimePhase = ((data as any)?.runtimePhase ?? 'idle') as ExecutionPhase;
  const reached = runtimePhase === 'completed';
  const missed = runtimePhase === 'stopped' || runtimePhase === 'failed' || runtimePhase === 'interrupted';
  const status = reached ? t('tradewind.canvas.output.reached')
    : missed ? t('tradewind.canvas.output.missed')
      : runtimePhase === 'running' ? t('tradewind.canvas.output.waiting') : t('tradewind.canvas.output.endpoint');
  const cls = [
    'tw-node', 'tw-node--output',
    selected ? 'tw-node--selected' : '',
    reached ? 'tw-node--output-complete' : '',
    missed ? 'tw-node--output-missed' : '',
  ].filter(Boolean).join(' ');
  return (
    <div className={cls}>
      <NodeResizer isVisible={!!selected} minWidth={120} minHeight={60} />
      <NodePort type="target" position={Position.Left} className="tw-handle" />
      <NodeFace>
        <NodeHeading type="output" label={(data as any)?.label ?? t('tradewind.canvas.node.output')} />
        <div className={`tw-node__state-line tw-node__state-line--${reached ? 'complete' : missed ? 'missed' : 'idle'}`}>
          <span className="tw-node__state-dot" />
          <span>{status}</span>
        </div>
        {memo && <div className="tw-node__memo">{memo}</div>}
      </NodeFace>
    </div>
  );
}
