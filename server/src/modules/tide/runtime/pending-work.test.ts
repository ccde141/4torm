import assert from 'node:assert/strict';
import test from 'node:test';
import { PendingWorkTracker } from './pending-work.js';

test('drain 等待已经登记的运行任务', async () => {
  const tracker = new PendingWorkTracker();
  let release!: () => void;
  const work = new Promise<void>(resolve => { release = resolve; });
  const tracked = tracker.track(work);
  let drained = false;
  const draining = tracker.drain().then(() => { drained = true; });

  await Promise.resolve();
  assert.equal(drained, false);
  release();
  await Promise.all([tracked, draining]);
  assert.equal(drained, true);
});

test('登记中的一项失败后仍等待其他任务排空', async () => {
  const tracker = new PendingWorkTracker();
  const blocked = Promise.withResolvers<void>();
  const failure = new Error('fixture write failed');
  const failed = assert.rejects(tracker.track(Promise.reject(failure)), failure);
  const pending = tracker.track(blocked.promise);
  let finished = false;
  const drain = assert.rejects(tracker.drain().finally(() => { finished = true; }), failure);
  await failed;
  assert.equal(finished, false);
  blocked.resolve();
  await Promise.all([pending, drain]);
});
