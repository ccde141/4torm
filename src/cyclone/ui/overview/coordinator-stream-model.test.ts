import test from 'node:test';
import assert from 'node:assert/strict';
import { applyCoordinatorFrame, coordinatorSources, type CoordinatorStream } from './coordinator-stream-model';
import type { CoordinatorCall } from './coordinator-model';

test('trace patches replace growing entries, reject stale frames and respect retention', () => {
  const entry = { seq: 1, generation: 1, timestamp: 'now', type: 'reasoning' as const, text: 'a' };
  let state: CoordinatorStream = { trace: { id: 'a', revision: 1, truncated: false, entries: [entry] } };
  state = applyCoordinatorFrame(state, { type: 'trace', firstSeq: 1, trace: { id: 'a', revision: 2, truncated: false, entries: [{ ...entry, text: 'ab' }] } });
  assert.equal(state.trace?.entries.length, 1); assert.equal(state.trace?.entries[0].text, 'ab');
  const same = applyCoordinatorFrame(state, { type: 'trace', firstSeq: 1, trace: { id: 'a', revision: 1, truncated: false, entries: [entry] } });
  assert.equal(same, state);
  state = applyCoordinatorFrame(state, { type: 'trace', firstSeq: 2, trace: { id: 'a', revision: 3, truncated: true, entries: [{ ...entry, seq: 2 }] } });
  assert.deepEqual(state.trace?.entries.map(item => item.seq), [2]);
  assert.equal(state.trace?.truncated, true);
});

test('conversation identity separates equal titles and keeps repeated requests from the same source together', () => {
  const call = { id: '1', source: { agentId: 'a', sessionId: 's' }, sourceTitle: '同名' } as CoordinatorCall;
  const groups = coordinatorSources([call, { ...call, id: '2' }, { ...call, id: '3', source: { agentId: 'b', sessionId: 's' } }]);
  assert.deepEqual(groups.map(items => items.map(item => item.id)), [['1', '2'], ['3']]);
});
