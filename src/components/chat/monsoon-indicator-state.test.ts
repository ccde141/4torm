import assert from 'node:assert/strict';
import test from 'node:test';
import { agentIndicatorState, sessionIndicatorState } from './monsoon-indicator-state';

const completed = { runId: 'r1', status: 'completed' as const, updatedAt: '2026-08-01T02:00:00.000Z' };
const earlierRead = '2026-08-01T01:59:59.999Z';

test('completion is unread until a click at or after completion, independent of the reply start time', () => {
  assert.equal(sessionIndicatorState({ run: completed, lastReadAt: earlierRead, unreadCount: 0 }), 'unread');
  assert.equal(sessionIndicatorState({ run: completed, lastReadAt: completed.updatedAt, unreadCount: 1 }), 'idle');
  assert.equal(sessionIndicatorState({ run: completed, lastReadAt: '2026-08-01T11:01:00+09:00' }), 'idle');
});

test('older sessions without a comparable timestamp retain their existing unread information', () => {
  assert.equal(sessionIndicatorState({}), 'idle');
  assert.equal(sessionIndicatorState({ unreadCount: 2 }), 'unread');
  assert.equal(sessionIndicatorState({ run: completed }), 'idle');
  assert.equal(sessionIndicatorState({ run: completed, unreadCount: 1 }), 'unread');
  assert.equal(sessionIndicatorState({ run: { ...completed, updatedAt: undefined }, lastReadAt: earlierRead }), 'idle');
});

test('an external unread reply after a read Monsoon run lights the session until the next read', () => {
  const lastReadAt = '2026-08-01T02:01:00.000Z';
  const sessionUpdatedAt = '2026-08-01T02:02:00.000Z';
  const session = { run: completed, lastReadAt, sessionUpdatedAt, unreadCount: 2 };
  assert.equal(sessionIndicatorState(session), 'unread');
  assert.equal(sessionIndicatorState({ ...session, unreadCount: 0 }), 'idle');
  assert.equal(sessionIndicatorState({ ...session, lastReadAt: sessionUpdatedAt }), 'idle');
  assert.equal(sessionIndicatorState({ ...session, lastReadAt: '2026-08-01T02:03:00.000Z' }), 'idle');
});

test('a new stream immediately supersedes the previous run, including before the stream has an ID', () => {
  assert.equal(sessionIndicatorState({ run: completed, localRunning: true }), 'working');
  assert.equal(sessionIndicatorState({ run: completed, localRunId: 'r2', waitingAskRunId: 'r1' }), 'working');
  assert.equal(sessionIndicatorState({ run: { ...completed, status: 'queued' } }), 'working');
  assert.equal(sessionIndicatorState({ run: { ...completed, status: 'running' } }), 'working');
  assert.equal(sessionIndicatorState({ run: { ...completed, status: 'failed' }, localRunId: 'r2' }), 'working');
});

test('only human intervention lights the attention indicator and stale questions cannot revive a terminal run', () => {
  const waiting = { ...completed, status: 'waiting' as const };
  assert.equal(sessionIndicatorState({ run: { ...waiting, phase: 'human-input' }, localRunId: 'r1' }), 'attention');
  assert.equal(sessionIndicatorState({ run: { ...waiting, phase: 'delegation-waiting' } }), 'working');
  assert.equal(sessionIndicatorState({ localRunId: 'r1', waitingAskRunId: 'r1' }), 'attention');
  assert.equal(sessionIndicatorState({ waitingAskRunId: 'r1' }), 'attention');
  assert.equal(sessionIndicatorState({ run: { ...completed, status: 'running' }, waitingAskRunId: 'r1' }), 'attention');
  assert.equal(sessionIndicatorState({ run: { ...completed, status: 'running' }, waitingAskRunId: 'old' }), 'working');
  assert.equal(sessionIndicatorState({ run: { ...completed, status: 'aborted' }, unreadCount: 3, waitingAskRunId: 'r1' }), 'idle');
  assert.equal(sessionIndicatorState({ run: { ...completed, status: 'crashed' }, localRunId: 'r1', waitingAskRunId: 'r1' }), 'error');
  assert.equal(sessionIndicatorState({ run: completed, lastReadAt: earlierRead, waitingAskRunId: 'r1' }), 'unread');
});

test('agent indicators combine sessions, work on other surfaces and model availability', () => {
  assert.equal(agentIndicatorState({ states: [] }), 'idle');
  assert.equal(agentIndicatorState({ states: ['idle', 'unread'] }), 'unread');
  assert.equal(agentIndicatorState({ states: ['unread', 'error'] }), 'error');
  assert.equal(agentIndicatorState({ states: ['error', 'working'] }), 'working');
  assert.equal(agentIndicatorState({ states: ['unread'], busy: true }), 'working');
  assert.equal(agentIndicatorState({ states: ['attention'], busy: true }), 'attention');
  assert.equal(agentIndicatorState({ states: ['attention'], modelUnavailable: true }), 'error');
  assert.equal(sessionIndicatorState({ run: completed, modelUnavailable: true }), 'error');
});
