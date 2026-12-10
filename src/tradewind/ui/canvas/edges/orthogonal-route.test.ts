import assert from 'node:assert/strict';
import test from 'node:test';
import { routeOrthogonalEdge, type OrthogonalRouteInput, type RouteObstacle, type RoutePoint } from './orthogonal-route';

const sourceBox: RouteObstacle = { id: 'source', x: 0, y: 60, width: 140, height: 100 };
const targetBox: RouteObstacle = { id: 'target', x: 340, y: 60, width: 140, height: 100 };
const forward: OrthogonalRouteInput = {
  source: { x: 140, y: 110, side: 'right' },
  target: { x: 340, y: 110, side: 'left' },
  sourceId: 'source', targetId: 'target', obstacles: [sourceBox, targetBox],
};

function crosses(a: RoutePoint, b: RoutePoint, box: RouteObstacle): boolean {
  const epsilon = 0.0001;
  if (a.x === b.x) return a.x > box.x + epsilon && a.x < box.x + box.width - epsilon
    && Math.min(a.y, b.y) < box.y + box.height - epsilon && Math.max(a.y, b.y) > box.y + epsilon;
  return a.y > box.y + epsilon && a.y < box.y + box.height - epsilon
    && Math.min(a.x, b.x) < box.x + box.width - epsilon && Math.max(a.x, b.x) > box.x + epsilon;
}

function checkRoute(input: OrthogonalRouteInput) {
  const route = routeOrthogonalEdge(input);
  assert.equal(route.avoidsObstacles, true);
  assert.deepEqual(route.points[0], { x: input.source.x, y: input.source.y });
  assert.deepEqual(route.points.at(-1), { x: input.target.x, y: input.target.y });
  assert.doesNotMatch(route.path, /NaN|Infinity/);
  for (let index = 1; index < route.points.length; index++) {
    const a = route.points[index - 1], b = route.points[index];
    assert.ok(a.x === b.x || a.y === b.y, 'all structural segments are orthogonal');
    for (const box of input.obstacles) assert.equal(crosses(a, b, box), false, `crosses ${box.id}`);
  }
  return route;
}

test('aligned forward ports use the direct connection without extra bends', () => {
  assert.deepEqual(checkRoute(forward).points, [{ x: 140, y: 110 }, { x: 340, y: 110 }]);
});

test('crossed port positions take a short orthogonal detour with exact endpoint directions', () => {
  const input: OrthogonalRouteInput = {
    ...forward,
    source: { x: 280, y: 260, side: 'right' },
    target: { x: 230, y: 110, side: 'left' },
    obstacles: [{ ...sourceBox, x: 140, y: 210 }, { ...targetBox, x: 230, y: 60 }],
  };
  const { points, path } = checkRoute(input);
  assert.ok(points[1].x > points[0].x);
  assert.ok(points.at(-2)!.x < points.at(-1)!.x);
  assert.match(path, / Q /);
  assert.ok(points.length <= 8, 'crossed ports should not create an oversized loop');
});

test('the route avoids an unrelated node blocking the otherwise direct connection', () => {
  const obstacles = [...forward.obstacles, { id: 'middle', x: 210, y: 40, width: 70, height: 140 }];
  const input = { ...forward, obstacles };
  const route = checkRoute(input);
  assert.ok(route.points.some(point => point.y < 40 || point.y > 180));
  assert.deepEqual(route, routeOrthogonalEdge(input));
});

test('unrelated distant nodes do not force a local route around the whole workflow', () => {
  const input: OrthogonalRouteInput = { ...forward, obstacles: [...forward.obstacles,
    { id: 'middle', x: 210, y: 40, width: 70, height: 140 },
    { id: 'distant-top', x: 1_000, y: -10_000, width: 80, height: 80 },
    { id: 'distant-bottom', x: 1_000, y: 10_000, width: 80, height: 80 },
  ] };
  const route = checkRoute(input);
  assert.ok(route.points.every(point => point.y > -100 && point.y < 300));
});

test('vertical and reversed-side ports preserve approach direction in negative coordinates', () => {
  const input: OrthogonalRouteInput = {
    source: { x: -50, y: -150, side: 'top' },
    target: { x: -320, y: -50, side: 'bottom' },
    sourceId: 'source', targetId: 'target',
    obstacles: [{ id: 'source', x: -110, y: -150, width: 120, height: 80 },
      { id: 'target', x: -380, y: -130, width: 120, height: 80 }],
  };
  const { points } = checkRoute(input);
  assert.ok(points[1].y < points[0].y);
  assert.ok(points.at(-2)!.y > points.at(-1)!.y);
});

test('all port-side combinations preserve their departure and arrival direction', () => {
  const sides = ['left', 'right', 'top', 'bottom'] as const;
  const directions = { left: [-1, 0], right: [1, 0], top: [0, -1], bottom: [0, 1] };
  const ports = (box: RouteObstacle) => ({
    left: { x: box.x, y: box.y + box.height / 2, side: 'left' as const },
    right: { x: box.x + box.width, y: box.y + box.height / 2, side: 'right' as const },
    top: { x: box.x + box.width / 2, y: box.y, side: 'top' as const },
    bottom: { x: box.x + box.width / 2, y: box.y + box.height, side: 'bottom' as const },
  });
  for (const from of sides) for (const to of sides) {
    const input = { ...forward, source: ports(sourceBox)[from], target: ports(targetBox)[to] };
    const { points } = checkRoute(input);
    const first = points[1], last = points.at(-2)!;
    const [dx, dy] = directions[from], [tx, ty] = directions[to];
    assert.ok((first.x - input.source.x) * dx + (first.y - input.source.y) * dy > 0, from);
    assert.ok((last.x - input.target.x) * tx + (last.y - input.target.y) * ty > 0, to);
  }
});

test('narrow and touching gaps reduce clearance instead of hiding the edge', () => {
  for (const gap of [0, 1, 5, 12, 24]) {
    const input: OrthogonalRouteInput = {
      ...forward, target: { x: 140 + gap, y: 110, side: 'left' },
      obstacles: [sourceBox, { ...targetBox, x: 140 + gap }],
    };
    checkRoute(input);
  }
});

test('visible self loops remain outside their owning node and keep both port endpoints', () => {
  const input: OrthogonalRouteInput = {
    source: { x: 140, y: 110, side: 'right' }, target: { x: 140, y: 110, side: 'right' },
    sourceId: 'source', targetId: 'source', obstacles: [sourceBox],
  };
  const route = checkRoute(input);
  assert.ok(route.points.length >= 6);
  assert.ok(route.points.some(point => point.y !== input.source.y));
  assert.ok(route.points[1].x > input.source.x);
  assert.ok(route.points.at(-2)!.x > input.target.x);
});

test('overlapping nodes retain a finite visible fallback and expose the blocked geometry', () => {
  const input: OrthogonalRouteInput = {
    ...forward, target: { x: 90, y: 130, side: 'left' },
    obstacles: [sourceBox, { ...targetBox, x: 90, y: 80 }],
  };
  const route = routeOrthogonalEdge(input);
  assert.equal(route.avoidsObstacles, false);
  assert.doesNotMatch(route.path, /NaN|Infinity/);
  assert.deepEqual(route.points[0], { x: 140, y: 110 });
  assert.deepEqual(route.points.at(-1), { x: 90, y: 130 });
});

test('unmeasured obstacles are ignored and invalid endpoints fail explicitly', () => {
  checkRoute({ ...forward, obstacles: [...forward.obstacles, { id: 'loading', x: 180, y: 0, width: 0, height: 0 }] });
  assert.throws(() => routeOrthogonalEdge({ ...forward, source: { ...forward.source, x: NaN } }), /finite/);
});
