/**
 * 信风自定义边
 *
 * 视觉规则：
 * - handoff（实线白，两端节点色）：默认普通信封传递
 * - note（虚线白，两端节点色）：行为约束注入
 * - rework（红）：Human Gate 打回路径
 */
import { useId, useMemo } from 'react';
import { BaseEdge, useStore, type EdgeProps, type ReactFlowState } from '@xyflow/react';
import { CANVAS_NODE_ITEMS } from '../context-menu-model';
import { routeOrthogonalEdge } from './orthogonal-route';
import { sameRoutingObstacles, selectRoutingObstacles } from './routing-obstacles';
import '../graph-drawing.css';
import './edge-surface.css';

function nodeColor(state: ReactFlowState, id: string): string {
  const node = state.nodeLookup.get(id);
  const snapshot = node?.data.node as { type?: string } | undefined;
  const type = node?.type === 'runtime' ? snapshot?.type : node?.type;
  return CANVAS_NODE_ITEMS.find(item => item.type === type)?.color ?? '#ecf0f3';
}

export function TradeWindEdge(props: EdgeProps) {
  const { sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data } = props;
  const d = (data ?? {}) as { kind?: string; rework?: boolean };
  const kind = d.kind ?? 'handoff';
  const isRework = !!d.rework;
  const paintId = `tw-edge-${useId().replace(/:/g, '')}`;
  const sourceColor = useStore(state => nodeColor(state, props.source));
  const targetColor = useStore(state => nodeColor(state, props.target));
  const obstacles = useStore(selectRoutingObstacles, sameRoutingObstacles);
  const route = useMemo(() => routeOrthogonalEdge({
    source: { x: sourceX, y: sourceY, side: sourcePosition },
    target: { x: targetX, y: targetY, side: targetPosition },
    sourceId: props.source, targetId: props.target, obstacles,
  }), [sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, props.source, props.target, obstacles]);
  const isNote = kind === 'note';

  const stroke = props.style?.stroke ?? (isRework ? 'var(--color-error)' : '#f5f7fa');
  const dash = props.style?.strokeDasharray ?? (isNote ? '6 4' : undefined);
  const tinted = !isRework && !props.style?.stroke;
  // Local endpoint fades also work on vertical and returning routes; the long middle stays white.
  const radius = Math.max(1, Math.min(96, Math.hypot(targetX - sourceX, targetY - sourceY) * .42));
  const arrowColor = tinted ? targetColor : stroke;

  return (
    <g className="tw-route" data-source={props.source} data-target={props.target}
      data-note={isNote || undefined} data-selected={props.selected || undefined}>
      <defs>
        {tinted && [{ x: sourceX, y: sourceY, color: sourceColor }, { x: targetX, y: targetY, color: targetColor }].map((end, index) => (
          <radialGradient key={index} id={`${paintId}-${index}`} gradientUnits="userSpaceOnUse"
            cx={end.x} cy={end.y} r={radius}>
            <stop offset="0" stopColor={end.color} />
            <stop offset=".4" stopColor={end.color} />
            <stop offset="1" stopColor={end.color} stopOpacity="0" />
          </radialGradient>
        ))}
        <marker id={`${paintId}-arrow`} viewBox="0 0 10 10" refX="9" refY="5"
          markerUnits="userSpaceOnUse" markerWidth="10" markerHeight="10" orient="auto-start-reverse">
          <path d="M 1 1 L 9 5 L 1 9 Z" fill={arrowColor} stroke="rgb(8 17 25 / .7)" strokeWidth=".7" />
        </marker>
      </defs>
      <path className="tw-route__outline" d={route.path} strokeDasharray={dash} />
      <BaseEdge
        id={props.id}
        path={route.path}
        markerStart={props.markerStart}
        markerEnd={props.markerEnd ? `url(#${paintId}-arrow)` : undefined}
        interactionWidth={props.interactionWidth}
        style={{ ...props.style, stroke, strokeWidth: 'var(--tw-route-width)', strokeDasharray: dash }}
      />
      {tinted && [0, 1].map(index => <path key={index} className="tw-route__tint" d={route.path}
        stroke={`url(#${paintId}-${index})`} strokeDasharray={dash} />)}
    </g>
  );
}
