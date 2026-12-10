import assert from 'node:assert/strict';
import test from 'node:test';
import type { CollaborationActivity } from './activity-contract.js';
import { CollaborationActivityFeed, type CollaborationActivityScope, type CollaborationActivitySource } from './activity.js';
import type { CollaborationContext } from './contracts.js';

const scope = { feature: 'source_area', agentId: 'agent-a', sessionId: 'session-a' };
const other = { ...scope, sessionId: 'session-b' };
const timestamp = '2026-11-20T08:00:00.000Z';
const caller = { feature: 'source_area', title: 'Source', role: 'agent' as const };
const receiver = { feature: 'target_area', title: 'Target', role: 'coordinator' as const };
const context: CollaborationContext = {
  actor: { type: 'human', id: 'fixture', actingAs: 'human' }, audience: 'human',
  enabledFeatures: new Set([scope.feature, receiver.feature]), permissions: new Set(['observe']), requestId: 'req-a',
};

function activity(id: string, sequence: number): CollaborationActivity {
  return { id, sequence, collaborationId: 'shared-route', timestamp, stage: 'dispatched', source: caller, target: receiver };
}

function fixtureSource(events: (scope: CollaborationActivityScope) => readonly CollaborationActivity[]) {
  const listeners = new Map<string, Set<() => void>>();
  const key = (scope: CollaborationActivityScope) => `${scope.feature}/${scope.agentId}/${scope.sessionId}`;
  const source: CollaborationActivitySource = {
    list: async scope => events(scope),
    subscribe(scope, changed) {
      const subscriptions = listeners.get(key(scope)) ?? new Set<() => void>();
      subscriptions.add(changed);
      listeners.set(key(scope), subscriptions);
      return () => { subscriptions.delete(changed); };
    },
  };
  return { source, notify(scope: CollaborationActivityScope) {
    for (const listener of listeners.get(key(scope)) ?? []) listener();
  } };
}

test('merges registered activity sources within the exact scope and reduces records to public fields', async () => {
  const feed = new CollaborationActivityFeed();
  const dispatched = activity('one', 1);
  const old = { ...activity('two', 2), stage: 'progress' as const, timestamp: '2026-11-20T09:00:00.000Z' };
  const delivered = { ...activity('two', 3), stage: 'delivery' as const, receiptCount: 1, report: 'private text',
    source: { ...receiver, modelContext: 'private inner context' }, target: caller, receiptIds: ['private receipt'] };
  const hidden = { ...activity('hidden', 100), target: { ...receiver, feature: 'ungranted_area' } };
  const invalid = { ...activity('invalid-clock', 100), timestamp: 'text, not a date' };
  const left = fixtureSource(owner => owner.sessionId === scope.sessionId ? [delivered, hidden, invalid] : []);
  const right = fixtureSource(owner => owner.sessionId === scope.sessionId ? [old, dispatched] : [activity('other', 5)]);
  feed.registerSource('a', left.source);
  feed.registerSource('b', right.source);

  const mutableScope = { ...scope };
  const grants = new Set(context.enabledFeatures);
  const aborted = new AbortController();
  const selected = feed.open(mutableScope, { ...context, enabledFeatures: grants, signal: aborted.signal });
  mutableScope.sessionId = other.sessionId;
  grants.add('ungranted_area');
  const independent = feed.open(other, context);
  assert.deepEqual((await independent.snapshot()).events.map(event => event.id), ['other']);
  assert.deepEqual((await selected.snapshot()).events, [dispatched, {
    ...activity('two', 3), stage: 'delivery', receiptCount: 1, source: receiver, target: caller,
  }]);

  let firstChanges = 0;
  let otherChanges = 0;
  selected.subscribe(() => { firstChanges++; });
  const closeOther = independent.subscribe(() => { otherChanges++; });
  left.notify(scope);
  right.notify(scope);
  left.notify(other);
  assert.deepEqual([firstChanges, otherChanges], [2, 1]);
  aborted.abort();
  closeOther();
  right.notify(scope);
  right.notify(other);
  assert.deepEqual([firstChanges, otherChanges], [2, 1]);
  await assert.rejects(selected.snapshot(), { name: 'AbortError' });
});

test('checks router permissions and returns the latest 200 events in deterministic ascending order', async () => {
  const feed = new CollaborationActivityFeed();
  const fixture = fixtureSource(() => Array.from({ length: 205 }, (_, index) => activity(`entry-${204 - index}`, 204 - index)));
  feed.registerSource('fixture', fixture.source);
  assert.throws(() => feed.registerSource('fixture', fixture.source), /重复注册/);
  assert.throws(() => feed.open(scope, { ...context, permissions: new Set() }), /没有执行此操作的权限/);
  assert.throws(() => feed.open(scope, { ...context, enabledFeatures: new Set([receiver.feature]) }), /未启用/);
  assert.throws(() => feed.open({ ...scope, sessionId: '..' }, context), /协作动态范围无效/);
  const { events } = await feed.open(scope, context).snapshot();
  assert.deepEqual(events.map(event => event.sequence), Array.from({ length: 200 }, (_, index) => index + 5));
});

test('scoped feedback projects only authorized, valid handoff handles and keeps the session payload compatible', async () => {
  const feed = new CollaborationActivityFeed();
  const handoff = {
    ...activity('handoff', 2), stage: 'handoff' as const,
    handoff: { id: 'ref-a', status: 'running' as const, resourceId: 'private-target',
      operation: { operationId: 'op-a', runId: 'run-a', payload: 'private-payload' } },
  };
  const valid = {
    ...handoff, handoff: { id: 'ref-a', status: 'running', operation: { operationId: 'op-a', runId: 'run-a' } },
  };
  const dispatch = activity('dispatch', 1);
  const entries = [
    { ...dispatch, handoff: handoff.handoff }, handoff,
    { ...handoff, id: 'missing-operation', handoff: { id: 'ref-b', status: 'completed' as const } },
    { ...handoff, id: 'invalid-run', handoff: { ...handoff.handoff, operation: { operationId: 'op-b', runId: '../run' } } },
    { ...handoff, id: 'ungranted-target', target: { ...receiver, feature: 'ungranted_area' } },
  ];
  // A provider can still send an incompatible event at runtime despite its declared contract.
  feed.registerSource('fixture', { ...fixtureSource(() => entries as CollaborationActivity[]).source,
    listByScope: async () => entries, subscribeByScope: () => () => {},
  });

  const scoped = { feature: scope.feature, actor: context.actor, scopeId: 'run-c' };
  assert.deepEqual((await feed.openByScope(scoped, context).snapshot()).events, [dispatch, valid]);
  assert.deepEqual((await feed.open(scope, context).snapshot()).events, [dispatch]);
});
