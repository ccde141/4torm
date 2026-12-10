/**
 * Note 节点 — 便签纸样式（暖黄色）
 */
import { Position, NodeResizer, type NodeProps } from '@xyflow/react';
import { NodeFace, NodeHeading, NodePort } from './NodePresentation';

export function NoteNode({ data, selected }: NodeProps) {
  const config = (data as any)?.config ?? {};
  const preview = String(config.content ?? '');
  const memo = (data as any)?.memo ?? '';
  return (
    <div className={`tw-node tw-node--note ${selected ? 'tw-node--selected' : ''}`}>
      <NodeResizer isVisible={!!selected} minWidth={120} minHeight={60} />
      <NodeFace>
        <NodeHeading type="note" label={(data as any)?.label ?? 'Note'} />
        {preview && <div className="tw-node__sub">{preview}</div>}
        {memo && <div className="tw-node__memo">{memo}</div>}
      </NodeFace>
      <NodePort type="source" position={Position.Right} className="tw-handle" />
    </div>
  );
}
