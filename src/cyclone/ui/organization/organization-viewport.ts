import { getNodesBounds, type Node, type Viewport } from '@xyflow/react';
import type { OrganizationSize } from './organization-types';

export const ORGANIZATION_MIN_ZOOM = 0.05;
const INITIAL_MAX_ZOOM = 1.15;

function median(values: number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
}

/** Frame the seats around their average center, with remote seats and backdrop groups excluded from the initial view. */
export function getOrganizationFocusViewport(nodes: Node[], { width, height }: OrganizationSize): Viewport | null {
  if (!width || !height) return null;
  const measured = nodes.filter(node => !node.hidden && !!node.measured?.width && !!node.measured?.height);
  const seats = measured.filter(node => node.type === 'seat');
  const points = (seats.length ? seats : measured).map(node => {
    const { x, y, width, height } = getNodesBounds([node]);
    return { node, x: x + width / 2, y: y + height / 2, diagonal: Math.hypot(width, height) };
  });
  if (!points.length) return null;

  const medianX = median(points.map(point => point.x));
  const medianY = median(points.map(point => point.y));
  const distances = points.map(point => Math.hypot(point.x - medianX, point.y - medianY));
  const medianDistance = median(distances);
  const deviation = median(distances.map(distance => Math.abs(distance - medianDistance)));
  // Keep ordinary uneven spacing. A seat must be several card widths beyond the main spread to be remote.
  const radius = medianDistance + Math.max(deviation * 3, median(points.map(point => point.diagonal)) * 2);
  const core = points.filter((_, index) => distances[index] <= radius);
  const center = core.reduce((sum, point) => ({ x: sum.x + point.x / core.length,
    y: sum.y + point.y / core.length }), { x: 0, y: 0 });
  const bounds = getNodesBounds(core.map(point => point.node));
  const spanX = 2 * Math.max(center.x - bounds.x, bounds.x + bounds.width - center.x);
  const spanY = 2 * Math.max(center.y - bounds.y, bounds.y + bounds.height - center.y);
  const zoom = Math.max(ORGANIZATION_MIN_ZOOM, Math.min(INITIAL_MAX_ZOOM, width * 0.8 / spanX, height * 0.72 / spanY));
  return { x: width / 2 - center.x * zoom, y: height / 2 - center.y * zoom, zoom };
}
