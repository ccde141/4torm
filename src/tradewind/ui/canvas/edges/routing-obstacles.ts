import type { ReactFlowState } from '@xyflow/react';

export interface RoutingObstacle {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Both editing and immutable run views keep their rendered measurements in this map. */
export function selectRoutingObstacles(state: Pick<ReactFlowState, 'nodeLookup'>): RoutingObstacle[] {
  const obstacles: RoutingObstacle[] = [];
  for (const node of state.nodeLookup.values()) {
    const width = node.measured?.width ?? node.width;
    const height = node.measured?.height ?? node.height;
    if (node.hidden || !width || !height) continue;
    obstacles.push({ id: node.id, x: node.internals.positionAbsolute.x,
      y: node.internals.positionAbsolute.y, width, height });
  }
  return obstacles;
}

/** Selection, tool output, and viewport changes do not change an edge's geometry. */
export function sameRoutingObstacles(previous: RoutingObstacle[], next: RoutingObstacle[]): boolean {
  return previous.length === next.length && previous.every((item, index) => {
    const other = next[index];
    return item.id === other.id && item.x === other.x && item.y === other.y
      && item.width === other.width && item.height === other.height;
  });
}
