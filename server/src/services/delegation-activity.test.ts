import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CollaborationActivityFeed } from '../engine/collaboration/activity.js';
import type { CollaborationContext } from '../engine/collaboration/contracts.js';
import {
  createDelegationEngine, type DelegationEngine, type FeatureDelegationOwner,
} from '../engine/delegation/public.js';
import { createDelegationActivitySource } from './delegation-activity.js';

test('collaboration activity is session scoped, durable, and contains structural facts only', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-delegation-activity-'));
  const owner = { agentId: 'private-agent-identity', sessionId: 'private-session-identity' };
  const other = { ...owner, sessionId: 'private-other-session' };
  const scope = { ...owner, feature: 'monsoon' };
  const coordinator = { role: 'coordinator' as const, agentId: 'private-coordinator-identity' };
  const engine = createDelegationEngine({ dataDir, async run(turn) {
    await turn.remember({ tool: 'private-tool-name', summary: 'private-tool-body' });
    await turn.report({ kind: 'information', text: 'private-progress-text', sender: coordinator });
    await turn.report({ kind: 'delivery', text: 'private-delivery-text', receiptIds: ['private-receipt-id'], sender: coordinator });
  } });
  t.after(async () => { await engine.dispose(); await fs.rm(dataDir, { recursive: true, force: true }); });
  const activity = createDelegationActivitySource(engine, new Map([['cyclone', '气旋'], ['tradewind', '信风']]));
  let changes = 0;
  const unsubscribe = activity.subscribe(scope, () => { changes++; });
  const input = { feature: 'cyclone', objective: 'private-objective', resourceId: 'private-resource-id' };
  const [{ id }, foreign] = await Promise.all([engine.create(owner, input), engine.create(other, input)]);
  await Promise.all([
    engine.wait(owner, id, { afterRevision: 0, timeoutMs: 1000 }),
    engine.wait(other, foreign.id, { afterRevision: 0, timeoutMs: 1000 }),
  ]);
  assert.equal(changes, 3);

  await engine.claimHandoff(owner, id, { handoffId: 'private-handoff-id',
    source: { feature: 'cyclone', receiptId: 'private-receipt-id', artifactId: 'private-artifact-id', revision: '1' },
    target: { feature: 'tradewind', resourceId: 'private-target-resource' },
  });
  await engine.recordHandoffOperation(owner, id, 'private-handoff-id', { operationId: 'private-operation-id', runId: 'private-run-id' });
  await engine.reportHandoffWaiting(owner, id, 'private-handoff-id', 'private-wait-receipt-id', 'private-question-text');
  await engine.finishHandoff(owner, id, 'private-handoff-id', { status: 'completed', receiptId: 'private-target-receipt' });
  await engine.accept(owner, id);

  const events = await activity.list(scope);
  assert.deepEqual(events.map(event => event.stage), ['dispatched', 'progress', 'delivery', 'question', 'delivery', 'accepted']);
  assert.ok(events.every(event => event.collaborationId === id));
  assert.deepEqual(events[0].source, { feature: 'monsoon', title: '季风', role: 'agent' });
  assert.deepEqual(events[2].source, { feature: 'cyclone', title: '气旋', role: 'coordinator' });
  assert.deepEqual(events[3].source, { feature: 'tradewind', title: '信风', role: 'framework' });
  assert.equal(events[4].receiptCount, 1);
  assert.doesNotMatch(JSON.stringify(events), /private-/);
  assert.equal(changes, events.length);
  assert.ok((await activity.list({ ...other, feature: 'monsoon' })).every(event => event.collaborationId === foreign.id));
  assert.deepEqual(await activity.list({ ...scope, feature: 'tradewind' }), []);

  const accepted = await engine.inspect(owner, id);
  await engine.acknowledge(owner, id, accepted.reports.at(-1)!.wakeRevision!);
  assert.deepEqual(await activity.list(scope), events);
  assert.equal(changes, events.length);
  unsubscribe();
});

test('registered areas project dispatch and reports to the exact designated scope', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-scoped-activity-'));
  const initiator: FeatureDelegationOwner = {
    feature: 'tide', actor: { type: 'human', id: 'private-human' }, scopeId: 'private-scheduled-task',
  };
  const recipient: FeatureDelegationOwner = {
    feature: 'tradewind', actor: { type: 'system', id: 'private-workflow' }, scopeId: 'private-workflow-run',
  };
  const engine = createDelegationEngine({ dataDir, async run(turn) {
    await turn.report({ kind: 'delivery', text: 'private-review', receiptIds: ['private-receipt'],
      sender: { role: 'coordinator', agentId: 'private-reviewer' } });
  } });
  t.after(async () => { await engine.dispose(); await fs.rm(dataDir, { recursive: true, force: true }); });
  const activity = createDelegationActivitySource(engine, new Map([
    ['tide', '潮汐'], ['tradewind', '信风'], ['convection', '对流'],
  ]));
  assert.ok(activity.listByScope);
  assert.ok(activity.subscribeByScope);
  let changes = 0;
  let observedChanges = 0;
  const stop = activity.subscribeByScope(recipient, () => { changes++; });
  const stopObserving = activity.subscribeByScope(initiator, () => { observedChanges++; });
  t.after(() => { stop(); stopObserving(); });

  const { id } = await engine.create(recipient, { feature: 'convection', objective: 'private-objective', initiator });
  await engine.wait(recipient, id, { afterRevision: 0, timeoutMs: 1000 });
  await engine.accept(recipient, id);

  const events = await activity.listByScope(recipient);
  assert.deepEqual(events.map(event => event.stage), ['dispatched', 'delivery', 'accepted']);
  assert.deepEqual(events[0].source, { feature: 'tide', title: '潮汐', role: 'human' });
  assert.deepEqual(events[1].source, { feature: 'convection', title: '对流', role: 'coordinator' });
  assert.deepEqual(events[1].target, { feature: 'tradewind', title: '信风', role: 'framework' });
  assert.deepEqual(events[2].source, events[1].target);
  assert.equal(events[1].receiptCount, 1);
  assert.equal(changes, events.length);
  assert.equal(observedChanges, events.length);
  assert.doesNotMatch(JSON.stringify(events), /private-/);
  assert.deepEqual(await activity.listByScope(initiator), events);
  assert.deepEqual(await activity.listByScope({ ...recipient, scopeId: 'another-run' }), []);
  assert.deepEqual(await activity.listByScope({ ...recipient, actor: { ...recipient.actor, type: 'agent' } }), []);
  assert.deepEqual(await activity.listByScope({ ...recipient, feature: 'tide' }), []);
});

test('generic feedback restores the exact downstream run from durable handoff state', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-handoff-activity-'));
  const scope: FeatureDelegationOwner = { feature: 'tide', actor: { type: 'system', id: 'scheduler' }, scopeId: 'scheduled-run' };
  const context: CollaborationContext = {
    actor: { ...scope.actor, actingAs: 'system' }, audience: 'internal', requestId: 'feedback-request',
    permissions: new Set(['observe']), enabledFeatures: new Set(['tide', 'tradewind', 'convection']),
  };
  const engine = createDelegationEngine({ dataDir, async run(turn) {
    await turn.report({ kind: 'delivery', text: 'private-source', receiptIds: ['private-source-receipt'] });
  } });
  const restored = createDelegationEngine({ dataDir, async run() { assert.fail('feedback must not rerun completed work'); } });
  t.after(async () => {
    await restored.dispose();
    await engine.dispose();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const { id } = await engine.create(scope, { feature: 'tradewind', objective: 'private-objective' });
  await engine.wait(scope, id, { afterRevision: 0, timeoutMs: 1000 });
  const open = (source: DelegationEngine) => {
    const feed = new CollaborationActivityFeed();
    feed.registerSource('delegation', createDelegationActivitySource(source, new Map()));
    return feed.openByScope(scope, context);
  };
  const feedback = open(engine);
  let changes = 0;
  const stop = feedback.subscribe(() => { changes++; });
  t.after(stop);

  const handoffId = 'h'.repeat(160);
  await engine.claimHandoff(scope, id, { handoffId,
    source: { feature: 'tradewind', receiptId: 'private-source-receipt', artifactId: 'private-artifact', revision: '1' },
    target: { feature: 'convection', resourceId: 'private-target-resource' },
  });
  const reserved = (await feedback.snapshot()).events.find(event => event.stage === 'handoff');
  assert.ok(reserved);
  assert.deepEqual(reserved.handoff, { id: handoffId, status: 'reserved' });
  assert.equal(changes, 1);

  const operation = { operationId: 'review-operation', runId: 'review-run' };
  await engine.recordHandoffOperation(scope, id, handoffId, operation);
  const running = (await feedback.snapshot()).events.find(event => event.stage === 'handoff');
  assert.ok(running);
  assert.equal(running.id, reserved.id);
  assert.equal(running.source.feature, 'tradewind');
  assert.equal(running.target.feature, 'convection');
  assert.ok(running.sequence > reserved.sequence);
  assert.deepEqual(running.handoff, { id: handoffId, status: 'running', operation });
  assert.equal(changes, 2);

  await engine.finishHandoff(scope, id, handoffId, { status: 'completed', receiptId: 'private-target-receipt' });
  const latest = (await feedback.snapshot()).events;
  assert.deepEqual(latest.find(event => event.stage === 'handoff')?.handoff, { id: handoffId, status: 'completed', operation });
  assert.doesNotMatch(JSON.stringify(latest), /private-/);
  assert.equal(changes, 3);
  stop();
  await engine.dispose();

  await restored.initialize();
  assert.deepEqual((await open(restored).snapshot()).events, latest);
});
