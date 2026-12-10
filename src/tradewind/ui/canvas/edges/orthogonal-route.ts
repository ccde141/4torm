export interface RoutePoint { x: number; y: number }
export type RouteSide = 'left' | 'right' | 'top' | 'bottom';
export interface RoutePort extends RoutePoint { side: RouteSide }
export interface RouteObstacle extends RoutePoint { id: string; width: number; height: number }
export interface OrthogonalRouteInput {
  source: RoutePort;
  target: RoutePort;
  obstacles: readonly RouteObstacle[];
  sourceId?: string;
  targetId?: string;
}
export interface OrthogonalRoute {
  path: string;
  points: RoutePoint[];
  /** False when overlapping node bounds prevent an unobstructed route. */
  avoidsObstacles: boolean;
}

interface Rectangle { id: string; left: number; right: number; top: number; bottom: number }
interface SearchStep { index: number; axis: number; cost: number; rank: number; previous?: SearchStep }
const LEAD = 18;
const CLEARANCES = [12, 4, 0];
const MAX_GRID_OBSTACLES = 36;
const MAX_SEARCH_STEPS = 8_000;
const BEND_COST = 18;
const EPSILON = 0.001;

/** Display geometry only. Direction, line style, and execution semantics belong to the caller. */
export function routeOrthogonalEdge(input: OrthogonalRouteInput): OrthogonalRoute {
  const { source, target } = input;
  if (![source.x, source.y, target.x, target.y].every(Number.isFinite)) {
    throw new TypeError('Edge endpoints must have finite coordinates');
  }
  const rectangles = input.obstacles.filter(box => box.width > 0 && box.height > 0
    && [box.x, box.y, box.width, box.height].every(Number.isFinite)).map(box => ({
    id: box.id, left: box.x, right: box.x + box.width, top: box.y, bottom: box.y + box.height,
  }));
  const sourceDirection = vector(source.side), targetDirection = vector(target.side);
  const facing = sourceDirection.x === -targetDirection.x && sourceDirection.y === -targetDirection.y;
  const aligned = sourceDirection.x ? source.y === target.y : source.x === target.x;
  const forward = (target.x - source.x) * sourceDirection.x + (target.y - source.y) * sourceDirection.y >= 0;
  if (facing && aligned && forward && segmentClear(source, target, rectangles)) {
    return result([{ x: source.x, y: source.y }, { x: target.x, y: target.y }], true, 0);
  }
  const samePort = equal(source, target) && source.side === target.side;
  let fallback: RoutePoint[] = [];
  for (const clearance of CLEARANCES) {
    const expanded = rectangles.map(box => expand(box, clearance));
    const start = lead(source, input.sourceId, expanded, rectangles);
    const finish = lead(target, input.targetId, expanded, rectangles);
    const candidates = samePort ? loopCandidates(start, source.side) : routeCandidates(start, finish, expanded);
    const leadClear = segmentClear(source, start, rectangles.filter(box => box.id !== input.sourceId))
      && segmentClear(finish, target, rectangles.filter(box => box.id !== input.targetId));
    const direct = candidates.find(points => pathCost(points) <= distance(start, finish) + BEND_COST * 3
      && clearPath(points, expanded));
    const middle = direct ?? (!samePort && leadClear ? searchRoute(start, finish, expanded) : undefined)
      ?? candidates.find(points => clearPath(points, expanded));
    const points = simplify([source, ...(middle ?? candidates[0]), target]);
    if (leadClear && middle && clearPath(points, rectangles)) return result(points, true, Math.min(10, clearance));
    fallback = shortestFallback(fallback, points, rectangles);
  }
  return result(fallback, false, 10);
}

function expand(box: Rectangle, padding: number): Rectangle {
  return { id: box.id, left: box.left - padding, right: box.right + padding,
    top: box.top - padding, bottom: box.bottom + padding };
}

function lead(port: RoutePort, ownerId: string | undefined, expanded: Rectangle[], actual: Rectangle[]): RoutePoint {
  const direction = vector(port.side);
  const owner = expanded.find(box => box.id === ownerId);
  let length = LEAD;
  if (owner) {
    const boundary = port.side === 'left' ? port.x - owner.left
      : port.side === 'right' ? owner.right - port.x
        : port.side === 'top' ? port.y - owner.top : owner.bottom - port.y;
    length = Math.max(length, boundary + 1);
  }
  for (const box of actual) {
    if (box.id === ownerId) continue;
    const distance = rayDistance(port, direction, box);
    if (distance > 0) length = Math.min(length, distance / 2);
  }
  return { x: port.x + direction.x * length, y: port.y + direction.y * length };
}

function vector(side: RouteSide): RoutePoint {
  switch (side) {
    case 'left': return { x: -1, y: 0 };
    case 'right': return { x: 1, y: 0 };
    case 'top': return { x: 0, y: -1 };
    case 'bottom': return { x: 0, y: 1 };
  }
}

function rayDistance(point: RoutePoint, direction: RoutePoint, box: Rectangle): number {
  if (direction.x && point.y > box.top && point.y < box.bottom) {
    return direction.x > 0 ? box.left - point.x : point.x - box.right;
  }
  if (direction.y && point.x > box.left && point.x < box.right) {
    return direction.y > 0 ? box.top - point.y : point.y - box.bottom;
  }
  return Infinity;
}

function routeCandidates(start: RoutePoint, finish: RoutePoint, boxes: Rectangle[]): RoutePoint[][] {
  const midX = (start.x + finish.x) / 2;
  const midY = (start.y + finish.y) / 2;
  const left = Math.min(start.x, finish.x, ...boxes.map(box => box.left)) - LEAD;
  const right = Math.max(start.x, finish.x, ...boxes.map(box => box.right)) + LEAD;
  const top = Math.min(start.y, finish.y, ...boxes.map(box => box.top)) - LEAD;
  const bottom = Math.max(start.y, finish.y, ...boxes.map(box => box.bottom)) + LEAD;
  return [
    [start, { x: finish.x, y: start.y }, finish],
    [start, { x: start.x, y: finish.y }, finish],
    ...[midX, left, right].map(x => [start, { x, y: start.y }, { x, y: finish.y }, finish]),
    ...[midY, top, bottom].map(y => [start, { x: start.x, y }, { x: finish.x, y }, finish]),
  ].map(simplify).sort((a, b) => pathCost(a) - pathCost(b));
}

function loopCandidates(start: RoutePoint, side: RouteSide): RoutePoint[][] {
  const direction = vector(side);
  const perpendicular = { x: -direction.y, y: direction.x };
  return [1, -1].flatMap(sign => [32, 64, 128].map(size => {
    const corner = { x: start.x + perpendicular.x * size * sign, y: start.y + perpendicular.y * size * sign };
    return [start, corner, { x: corner.x + direction.x * size, y: corner.y + direction.y * size },
      { x: start.x + direction.x * size, y: start.y + direction.y * size }, start];
  }));
}

function searchRoute(start: RoutePoint, finish: RoutePoint, boxes: Rectangle[]): RoutePoint[] | undefined {
  const relevant = [...boxes].sort((a, b) => distanceTo(a, start, finish) - distanceTo(b, start, finish))
    .slice(0, MAX_GRID_OBSTACLES);
  const xs = coordinates(start.x, finish.x, relevant.flatMap(box => [box.left, box.right]));
  const ys = coordinates(start.y, finish.y, relevant.flatMap(box => [box.top, box.bottom]));
  const columns = xs.length;
  const first = ys.indexOf(start.y) * columns + xs.indexOf(start.x);
  const last = ys.indexOf(finish.y) * columns + xs.indexOf(finish.x);
  const queue: SearchStep[] = [{ index: first, axis: 0, cost: 0, rank: 0 }];
  const visited = new Set<number>();
  let iterations = 0;
  while (queue.length && iterations++ < MAX_SEARCH_STEPS) {
    const current = queue.shift()!;
    const key = current.index * 3 + current.axis;
    if (visited.has(key)) continue;
    visited.add(key);
    if (current.index === last) return trace(current, xs, ys);
    const column = current.index % columns;
    const row = Math.floor(current.index / columns);
    const here = { x: xs[column], y: ys[row] };
    const neighbors = [[column - 1, row, 1], [column + 1, row, 1], [column, row - 1, 2], [column, row + 1, 2]];
    for (const [x, y, axis] of neighbors) {
      if (x < 0 || y < 0 || x >= xs.length || y >= ys.length) continue;
      const index = y * columns + x;
      const next = { x: xs[x], y: ys[y] };
      if (visited.has(index * 3 + axis) || !segmentClear(here, next, boxes)) continue;
      const bend = current.axis && current.axis !== axis ? BEND_COST : 0;
      const cost = current.cost + distance(here, next) + bend;
      enqueue(queue, { index, axis, cost, rank: cost + distance(next, finish), previous: current });
    }
  }
}

function coordinates(first: number, last: number, values: number[]): number[] {
  const unique = [...new Set([first, last, ...values])].sort((a, b) => a - b);
  return [unique[0] - LEAD, ...unique, unique.at(-1)! + LEAD];
}

function distanceTo(box: Rectangle, start: RoutePoint, finish: RoutePoint): number {
  const x = Math.max(0, Math.min(start.x, finish.x) - box.right, box.left - Math.max(start.x, finish.x));
  const y = Math.max(0, Math.min(start.y, finish.y) - box.bottom, box.top - Math.max(start.y, finish.y));
  return x + y;
}

function enqueue(queue: SearchStep[], item: SearchStep): void {
  let low = 0;
  let high = queue.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (queue[middle].rank <= item.rank) low = middle + 1;
    else high = middle;
  }
  queue.splice(low, 0, item);
}

function trace(step: SearchStep, xs: number[], ys: number[]): RoutePoint[] {
  const points: RoutePoint[] = [];
  for (let current: SearchStep | undefined = step; current; current = current.previous) {
    points.push({ x: xs[current.index % xs.length], y: ys[Math.floor(current.index / xs.length)] });
  }
  return simplify(points.reverse());
}

function segmentClear(a: RoutePoint, b: RoutePoint, boxes: Rectangle[]): boolean {
  return !boxes.some(box => a.x === b.x
    ? a.x > box.left + EPSILON && a.x < box.right - EPSILON
      && Math.min(a.y, b.y) < box.bottom - EPSILON && Math.max(a.y, b.y) > box.top + EPSILON
    : a.y > box.top + EPSILON && a.y < box.bottom - EPSILON
      && Math.min(a.x, b.x) < box.right - EPSILON && Math.max(a.x, b.x) > box.left + EPSILON);
}

function clearPath(points: RoutePoint[], boxes: Rectangle[]): boolean {
  return points.every((point, index) => !index || segmentClear(points[index - 1], point, boxes));
}

function shortestFallback(previous: RoutePoint[], next: RoutePoint[], boxes: Rectangle[]): RoutePoint[] {
  const hits = (points: RoutePoint[]) => points.reduce((total, point, index) =>
    total + (index && !segmentClear(points[index - 1], point, boxes) ? 1 : 0), 0);
  if (!previous.length || hits(next) < hits(previous)) return next;
  return hits(next) === hits(previous) && pathCost(next) < pathCost(previous) ? next : previous;
}

function simplify(points: RoutePoint[]): RoutePoint[] {
  const clean: RoutePoint[] = [];
  for (const point of points) {
    const last = clean.at(-1);
    if (last && equal(last, point)) continue;
    const before = clean.at(-2);
    if (before && last && (before.x === last.x && last.x === point.x || before.y === last.y && last.y === point.y)
      && (last.x - before.x) * (point.x - last.x) + (last.y - before.y) * (point.y - last.y) >= 0) clean.pop();
    clean.push({ x: point.x, y: point.y });
  }
  return clean;
}

function equal(a: RoutePoint, b: RoutePoint): boolean { return a.x === b.x && a.y === b.y; }
function distance(a: RoutePoint, b: RoutePoint): number { return Math.abs(a.x - b.x) + Math.abs(a.y - b.y); }
function pathCost(points: RoutePoint[]): number {
  return points.reduce((cost, point, index) => cost + (index ? distance(points[index - 1], point) : 0), 0)
    + Math.max(0, points.length - 2) * BEND_COST;
}

function result(points: RoutePoint[], avoidsObstacles: boolean, cornerRadius: number): OrthogonalRoute {
  let path = `M ${points[0].x} ${points[0].y}`;
  for (let index = 1; index < points.length - 1; index++) {
    const previous = points[index - 1], corner = points[index], next = points[index + 1];
    const before = distance(previous, corner), after = distance(corner, next);
    const radius = Math.min(cornerRadius, before / 2, after / 2);
    const inX = corner.x + (previous.x - corner.x) * radius / before;
    const inY = corner.y + (previous.y - corner.y) * radius / before;
    const outX = corner.x + (next.x - corner.x) * radius / after;
    const outY = corner.y + (next.y - corner.y) * radius / after;
    path += ` L ${inX} ${inY} Q ${corner.x} ${corner.y} ${outX} ${outY}`;
  }
  const last = points.at(-1)!;
  path += ` L ${last.x} ${last.y}`;
  return { path, points, avoidsObstacles };
}
