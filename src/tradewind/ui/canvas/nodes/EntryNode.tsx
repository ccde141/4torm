/**
 * Entry 节点 — 工作流入口（蓝色圆角小方块）
 */
import { Position, NodeResizer, type NodeProps } from '@xyflow/react';
import { NodeFace, NodeHeading, NodePort } from './NodePresentation';
import { useLocale } from '../../../../i18n/LocaleContext';

export function EntryNode({ data, selected }: NodeProps) {
  const { t } = useLocale();
  const memo = (data as any)?.memo ?? '';
  return (
    <div className={`tw-node tw-node--entry ${selected ? 'tw-node--selected' : ''}`}>
      <NodeResizer isVisible={!!selected} minWidth={120} minHeight={60} />
      <NodeFace>
        <NodeHeading type="entry" label={(data as any)?.label ?? t('tradewind.canvas.node.entry')} />
        {memo && <div className="tw-node__memo">{memo}</div>}
      </NodeFace>
      <NodePort type="source" position={Position.Right} className="tw-handle" />
    </div>
  );
}
