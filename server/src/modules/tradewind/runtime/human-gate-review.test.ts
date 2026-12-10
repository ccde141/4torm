import assert from 'node:assert/strict';
import test from 'node:test';
import { assertHumanGateReviewed, readHumanGateReview } from './human-gate-review.js';

test('gate proof requires all pages and is bound to the arrival and the same reviewer', () => {
  const gate = { executionId: 'run-1', arrivedAt: 1, envelopeContent: '核对'.repeat(1600), resolve: () => {} };
  const first = readHumanGateReview(gate, 'coordinator:a');
  assert.ok(first.nextCursor);
  assert.equal(first.reviewRevision, undefined);
  assert.throws(() => assertHumanGateReviewed(gate, 'coordinator:a', first.nextCursor), /全部分页/);
  assert.throws(() => readHumanGateReview(gate, 'coordinator:b', first.nextCursor), /全部分页/);
  const last = readHumanGateReview(gate, 'coordinator:a', first.nextCursor);
  assert.ok(last.reviewRevision);
  assert.equal(first.envelopeContent + last.envelopeContent, gate.envelopeContent);
  assert.doesNotThrow(() => assertHumanGateReviewed(gate, 'coordinator:a', last.reviewRevision));
  assert.throws(() => assertHumanGateReviewed({ ...gate }, 'coordinator:a', last.reviewRevision), /全部分页/);
  assert.throws(() => assertHumanGateReviewed(gate, 'coordinator:b', last.reviewRevision), /全部分页/);
});
