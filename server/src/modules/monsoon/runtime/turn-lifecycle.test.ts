import assert from 'node:assert/strict';
import test from 'node:test';
import { MonsoonSessionRegistry, type MonsoonRunnerHandle } from './session-registry.js';

function fakeRunner(): MonsoonRunnerHandle {
  return {
    isBusy: () => false, isSuspended: () => true, getAgentId: () => 'agent-a',
    getModel: () => 'model-a', getInputRuntime: () => null, abort: () => {},
  };
}

test('a new turn reserves its session and lease, then releases both', () => {
  let released = 0;
  const registry = new MonsoonSessionRegistry(() => () => { released++; });
  const first = registry.reserve('session-a', 'agent-a', 'first', fakeRunner);
  assert.ok(first);
  assert.equal(registry.reserve('session-a', 'agent-a', 'second', fakeRunner), null);
  registry.clear('session-a', first, 'first');
  const second = registry.reserve('session-a', 'agent-a', 'second', fakeRunner);
  assert.ok(second);
  assert.notEqual(second, first);
  registry.clear('session-a', first, 'first');
  assert.equal(registry.get('session-a'), second);
  registry.clear('session-a', second, 'second');
  assert.equal(released, 2);
});

test('resume accepts exactly one claimant for a suspended turn', () => {
  const registry = new MonsoonSessionRegistry(() => () => {});
  const runner = registry.reserve('session-a', 'agent-a', 'initial', fakeRunner)!;
  assert.equal(registry.claimResume('session-a', runner, 'resume'), false);
  registry.markWaiting('session-a', runner, 'initial');
  assert.equal(registry.claimResume('session-a', runner, 'resume'), true);
  assert.equal(registry.claimResume('session-a', runner, 'another'), false);
  registry.clear('session-a', runner, 'initial');
  assert.equal(registry.claim('session-a')?.runId, 'resume');
});

test('failed construction and shutdown each release their lease once', () => {
  let released = 0;
  let aborted = 0;
  const registry = new MonsoonSessionRegistry(() => () => { released++; });
  assert.throws(() => registry.reserve('s', 'a', 'run', () => { throw new Error('construction'); }), /construction/);
  assert.equal(registry.get('s'), undefined);
  const runner = registry.reserve('s', 'a', 'run', () => ({ ...fakeRunner(), abort: () => { aborted++; } }))!;
  registry.stopAll();
  registry.stopAll();
  assert.equal(registry.get('s'), runner);
  registry.releaseAll();
  assert.equal(registry.get('s'), undefined);
  assert.equal(released, 2);
  assert.equal(aborted, 1);
  registry.clear('s', runner, 'run');
  assert.equal(released, 2);
});

test('probe snapshot follows real running and waiting transitions', () => {
  const registry = new MonsoonSessionRegistry(() => () => {});
  const running = registry.reserve('run', 'agent-a', 'running', fakeRunner)!;
  const waiting = registry.reserve('wait', 'agent-a', 'waiting', fakeRunner)!;
  registry.markRunning('run', running, 'running');
  registry.markWaiting('wait', waiting, 'waiting');
  const snapshot = registry.snapshot();
  assert.deepEqual(snapshot.items.map(item => [item.operationId, item.status]), [
    ['run', 'running'], ['wait', 'waiting'],
  ]);
  registry.clear('run', running, 'running');
  assert.notEqual(registry.snapshot().revision, snapshot.revision);
});
