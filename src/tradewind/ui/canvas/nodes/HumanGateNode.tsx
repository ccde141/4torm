/**
 * Human Gate 节点 — 暂停点（金黄色主色调）
 *
 * 与 AgentNode 同构的矩形布局，不用异形。
 * waiting 状态时节点闪烁 + 按钮可点击打开编辑面板。
 */
import { useEffect, useState } from 'react';
import { Position, NodeResizer, type NodeProps } from '@xyflow/react';
import { NodeFace, NodeHeading, NodePort } from './NodePresentation';
import { nodeMinimumSize } from '../node-size';
import { useLocale } from '../../../../i18n/LocaleContext';

export function HumanGateNode({ id, data, selected }: NodeProps) {
  const { t } = useLocale();
  const label = (data as any)?.label ?? t('tradewind.canvas.node.gate');
  const memo = (data as any)?.memo ?? '';
  const running = !!(window as any).__tw_running;

  const [status, setStatus] = useState<{
    busy: boolean;
    envelopePending: boolean;
    humanGate?: { waiting: true; envelopeContent: string; arrivedAt: number };
  }>({ busy: false, envelopePending: false });

  useEffect(() => {
    const update = () => {
      const all = (window as any).__tw_node_status || {};
      setStatus(all[id] || { busy: false, envelopePending: false });
    };
    update();
    window.addEventListener('tw-node-status', update);
    return () => window.removeEventListener('tw-node-status', update);
  }, [id]);

  const openPanel = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!running || !status.humanGate?.waiting) return;
    window.dispatchEvent(new CustomEvent('tw-open-gate', {
      detail: { nodeId: id, label, envelopeContent: status.humanGate.envelopeContent },
    }));
  };

  const waiting = !!status.humanGate?.waiting;
  const cls = [
    'tw-node', 'tw-node--gate',
    selected ? 'tw-node--selected' : '',
    waiting ? 'tw-node--gate-waiting' : '',
    status.envelopePending ? 'tw-node--envelope' : '',
  ].filter(Boolean).join(' ');

  return (
    <div className={cls}>
      <NodeResizer isVisible={!!selected} {...nodeMinimumSize('human-gate')} />
      <NodePort type="target" position={Position.Left} className="tw-handle" />
      <NodeFace>
        <NodeHeading type="human-gate" label={label} />
        <div className={`tw-node__state-line ${waiting ? 'tw-node__state-line--waiting' : ''}`}>
          <span className="tw-node__state-dot" />
          <span>{waiting ? t('tradewind.canvas.gate.waitingReview') : running ? t('tradewind.canvas.gate.waitingEnvelope') : t('tradewind.canvas.gate.notStarted')}</span>
        </div>
        {memo && <div className="tw-node__memo">{memo}</div>}
        {waiting && (
          <button type="button" className="nodrag nopan tw-node__gate-action" onClick={openPanel} title={t('tradewind.canvas.gate.reviewHint')}>
            <span>{t('tradewind.canvas.gate.review')}</span><span className="tw-node__action-arrow" aria-hidden="true">↗</span>
          </button>
        )}
      </NodeFace>
      <NodePort type="source" position={Position.Right} className="tw-handle" />
    </div>
  );
}
