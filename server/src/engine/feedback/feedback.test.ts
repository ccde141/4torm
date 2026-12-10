import assert from 'node:assert/strict';
import test from 'node:test';
import type { CollaborationActivity } from '../collaboration/activity-contract.js';
import type { CollaborationContext } from '../collaboration/contracts.js';
import { FeedbackEngine, type ScopedCollaborationActivity } from './public.js';

const actor = { type: 'human', id: 'reader', actingAs: 'human' } as const;
const context: CollaborationContext = {
  actor, audience: 'human', enabledFeatures: new Set(['source_area', 'target_area']),
  permissions: new Set(['observe']), requestId: 'request-a',
};
const scope = { feature: 'source_area', actor, scopeId: 'run-a' };
const activity: CollaborationActivity = {
  id: 'event-1', collaborationId: 'collaboration-a', timestamp: '2026-11-20T08:00:00.000Z',
  sequence: 1, stage: 'dispatched',
  source: { feature: 'source_area', title: 'Source', role: 'human' },
  target: { feature: 'target_area', title: 'Target', role: 'coordinator' },
};

test('passes an authorized exact scope to newly registered readers and detaches subscriptions on abort', async () => {
  const feedback = new FeedbackEngine();
  const actualScopes: ScopedCollaborationActivity[] = [];
  let listener: (() => void) | undefined;
  feedback.activity.registerSource('fixture', {
    async listByScope(value) {
      actualScopes.push(value);
      return value.scopeId === scope.scopeId ? [activity] : [];
    },
    subscribeByScope(value, changed) {
      actualScopes.push(value);
      listener = changed;
      return () => { listener = undefined; };
    },
  });
  const aborted = new AbortController();
  const view = feedback.openActivity(scope, { ...context, signal: aborted.signal });
  assert.deepEqual((await view.snapshot()).events, [activity]);
  assert.deepEqual((await feedback.openActivity({ ...scope, scopeId: 'run-b' }, context).snapshot()).events, []);
  let changes = 0;
  view.subscribe(() => { changes++; });
  listener?.();
  const lateChange = listener;
  aborted.abort();
  assert.equal(listener, undefined);
  lateChange?.();
  assert.equal(changes, 1);
  await assert.rejects(view.snapshot(), { name: 'AbortError' });
  assert.throws(() => feedback.openActivity({ ...scope, actor: { ...actor, id: 'other' } }, context),
    /无法读取其他身份/);
  assert.deepEqual(actualScopes.map(value => value.scopeId), ['run-a', 'run-b', 'run-a']);
});

test('reads and subscribes only to the requested run with observe authority', async () => {
  const feedback = new FeedbackEngine();
  const checkedOperations: string[] = [];
  let subscriptions = 0;
  let lateChange: (() => void) | undefined;
  feedback.bindOperations({
    async inspectOperation(feature, identity, receivedContext) {
      checkedOperations.push(`${feature}/${identity.operationId}/${identity.runId}`);
      assert.equal(receivedContext.actor.id, actor.id);
      return { ...identity, title: 'A', status: 'running' };
    },
    subscribeOperation(feature, identity, _context, changed) {
      checkedOperations.push(`${feature}/${identity.operationId}/${identity.runId}`);
      subscriptions++;
      lateChange = changed;
      changed();
      return () => { subscriptions--; };
    },
  });
  const input = { feature: 'source_area', operationId: 'operation-a', runId: 'run-a' };
  const aborted = new AbortController();
  const view = feedback.openOperation(input, { ...context, signal: aborted.signal });
  assert.throws(() => feedback.openOperation(input, { ...context, permissions: new Set() }),
    /没有执行此操作的权限/);
  assert.throws(() => feedback.openOperation({ ...input, runId: '...' }, context), /运行句柄无效/);
  assert.deepEqual(await view.snapshot(), { ...input, title: 'A', status: 'running' });
  let changes = 0;
  const close = view.subscribe(() => { changes++; });
  assert.equal(subscriptions, 1);
  aborted.abort();
  close?.();
  lateChange?.();
  assert.equal(subscriptions, 0);
  assert.equal(changes, 1);
  await assert.rejects(view.snapshot(), { name: 'AbortError' });
  assert.deepEqual(checkedOperations, ['source_area/operation-a/run-a', 'source_area/operation-a/run-a']);
});
