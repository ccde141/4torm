import assert from 'node:assert/strict';
import test from 'node:test';
import { nodeDisplaySize, nodeMinimumSize } from './node-size';

test('old undersized action nodes render at the same minimum enforced by resizing', () => {
  for (const type of ['agent', 'meeting', 'human-gate']) {
    const snapshot = Object.freeze({ type, width: 120, height: 60 });
    const minimum = nodeMinimumSize(type);
    assert.deepEqual(nodeDisplaySize(snapshot), { width: minimum.minWidth, height: minimum.minHeight });
    assert.equal(snapshot.height, 60);
  }
});

test('larger dimensions and sizes of nodes without conversation actions are preserved', () => {
  assert.deepEqual(nodeDisplaySize({ type: 'agent', width: 280, height: 240 }), { width: 280, height: 240 });
  assert.deepEqual(nodeDisplaySize({ type: 'meeting', width: 280, height: 60 }), { width: 280, height: 156 });
  for (const type of ['entry', 'note', 'output']) {
    assert.deepEqual(nodeDisplaySize({ type, width: 120, height: 60 }), { width: 120, height: 60 });
    assert.deepEqual(nodeDisplaySize({ type }), { width: undefined, height: undefined });
  }
});
