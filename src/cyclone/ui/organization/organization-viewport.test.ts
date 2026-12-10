import assert from 'node:assert/strict';
import test from 'node:test';
import type { Node } from '@xyflow/react';
import { getOrganizationFocusViewport } from './organization-viewport';

const canvas = { width: 1000, height: 700 };
const seat = (id: string, x: number, y: number): Node => ({
  id, type: 'seat', position: { x, y }, measured: { width: 210, height: 110 }, data: {},
});

test('frames the main cluster around the average center of its cards', () => {
  const nodes = [seat('a', 780, 540), seat('b', 1080, 540), seat('c', 900, 710),
    seat('remote', -8700, 5200), { ...seat('group', 4000, 6000), type: 'group' }];
  const before = structuredClone(nodes);
  const view = getOrganizationFocusViewport(nodes, canvas);
  assert.ok(view);
  assert.equal((canvas.width / 2 - view.x) / view.zoom, 1025);
  assert.ok(Math.abs((canvas.height / 2 - view.y) / view.zoom - (595 + 595 + 765) / 3) < 0.00001);
  assert.ok(view.zoom >= 0.9);
  assert.deepEqual(nodes, before);
});

test('keeps a balanced layout visible even when its two sets are far apart', () => {
  const nodes = [seat('a', -800, 400), seat('b', -800, 560), seat('c', 3000, 400), seat('d', 3000, 560)];
  const view = getOrganizationFocusViewport(nodes, canvas);
  assert.ok(view);
  assert.ok(view.zoom < 0.3);
  for (const node of nodes) {
    assert.ok(view.x + node.position.x * view.zoom >= 0);
    assert.ok(view.x + (node.position.x + 210) * view.zoom <= canvas.width);
  }
});

test('frames groups when there are no seats and skips an empty or unmeasured canvas', () => {
  const group = { ...seat('group', -1200, -900), type: 'group', measured: { width: 700, height: 530 } };
  assert.equal(getOrganizationFocusViewport([], canvas), null);
  assert.equal(getOrganizationFocusViewport([{ ...group, measured: undefined }], canvas), null);
  assert.equal(getOrganizationFocusViewport([group], { width: 0, height: 700 }), null);
  const view = getOrganizationFocusViewport([group], canvas);
  assert.ok(view);
  assert.ok(Math.abs((canvas.width / 2 - view.x) / view.zoom - (-850)) < 0.00001);
  assert.ok(Math.abs((canvas.height / 2 - view.y) / view.zoom - (-635)) < 0.00001);
});
