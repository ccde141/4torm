import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { CollaborationContext } from '../../../engine/collaboration/contracts.js';
import { CollaborationRouter } from '../../../engine/collaboration/router.js';
import { createConvectionFeature } from '../api/factory.js';
import type { ConvectionStreamEvent } from '../execution/stream-events.js';

const human: CollaborationContext = {
  actor: { type: 'human', id: 'fixture', actingAs: 'human' }, audience: 'human',
  permissions: new Set(['observe']), enabledFeatures: new Set(['convection']), requestId: 'fixture',
};

test('all failed public seats settle as failed and stay addressable without transcript messages', async t => {
  const { feature, session, router } = await fixture(t);
  t.mock.method(globalThis, 'fetch', async () => providerFailure());
  const prepared = await feature.discussionRounds.prepare({
    sessionId: session.id, round: 'public', plan: { mode: 'round' },
  });
  const events: ConvectionStreamEvent[] = [];
  await prepared.run(event => events.push(event));
  const { runId } = prepared.receipt;
  const totals = { total: 2, completed: 0, failed: 2, skipped: 0 };
  assert.equal(events.filter(event => event.type === 'agent-failed').length, 2);
  assert.deepEqual(events.at(-1), { type: 'round-result', status: 'failed', seatResults: totals });
  assert.deepEqual((await feature.runs.get(session.id, runId))?.seatResults, totals);
  assert.equal((await feature.sessions.require(session.id)).publicMessages.length, 0);
  assert.equal((await router.inspectOperation('convection', { operationId: session.id, runId }, human)).status, 'failed');
  const agent: CollaborationContext = { ...human, actor: { type: 'agent', id: 'first', actingAs: 'human' }, audience: 'agent' };
  const history = await router.invoke({ feature: 'convection', method: 'listDiscussionRounds',
    input: { sessionId: session.id } }, agent) as { items: Array<{ status: string; roundId: string }> };
  assert.equal(history.items[0]?.status, 'failed');
  assert.equal(history.items[0]?.roundId, runId);
  const exact = await router.invoke({ feature: 'convection', method: 'readDiscussionRound',
    input: { sessionId: session.id, roundId: runId } }, agent) as { complete: boolean; messages: unknown[] };
  assert.equal(exact.complete, false);
  assert.deepEqual(exact.messages, []);
});

for (const next of ['resume', 'stop', 'clear'] as const) {
  test(`paused round projection reconciles ${next} against the current plan`, async t => {
    const { feature, session, router } = await fixture(t);
    const entered = Promise.withResolvers<void>();
    const start = Promise.withResolvers<void>();
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async () => {
      if (++calls !== 1) return providerFailure();
      entered.resolve();
      await start.promise;
      return providerAnswer();
    });
    const run = await feature.discussionRounds.start({ sessionId: session.id, round: 'public', message: '议题' });
    const identity = { operationId: session.id, runId: run.runId };
    try {
      await entered.promise;
      await feature.discussionRounds.pauseRound(run);
    } finally { start.resolve(); await feature.discussionRounds.drain(); }
    assert.equal(calls, 1);
    assert.equal((await router.inspectOperation('convection', identity, human)).status, 'waiting');
    assert.equal((await feature.runs.latest(session.id))?.status, 'paused');
    assert.equal((await feature.sessions.require(session.id)).runPlan?.steps[0]?.state, 'completed');

    if (next === 'resume') {
      const resumed = await feature.discussionRounds.resumeRound(run);
      await feature.discussionRounds.drain();
      const finished = await feature.runs.get(session.id, resumed.runId);
      assert.equal(finished?.status, 'partial');
      assert.deepEqual(finished.seatResults, { total: 2, completed: 1, failed: 1, skipped: 0 });
      const fact = await router.inspectOperation('convection', { ...identity, runId: resumed.runId }, human);
      assert.equal(fact.errorCode, 'CONVECTION_ROUND_PARTIAL');
      assert.equal(fact.completedUnits, 1);
    } else if (next === 'stop') {
      await feature.discussionRounds.abortRound(run);
    } else {
      await feature.sessions.resetContext(session.id, 'clean');
    }
    assert.equal((await router.inspectOperation('convection', identity, human)).status, 'aborted');
    assert.equal((await feature.runs.get(session.id, run.runId))?.status, 'paused');
    assert.equal((await feature.sessions.require(session.id)).runPlan, undefined);
    const overview = await router.observe('convection', { view: 'summary' }, human);
    assert.equal(overview.items[0]?.status, next === 'resume' ? 'failed' : 'aborted');
    assert.equal(overview.items[0]?.errorCode, next === 'resume' ? 'CONVECTION_ROUND_PARTIAL' : undefined);
  });
}

async function fixture(t: test.TestContext) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-convection-settlement-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  await fs.mkdir(path.join(dataDir, 'agents'));
  await fs.writeFile(path.join(dataDir, 'agents', 'registry.json'), JSON.stringify(Object.fromEntries(
    ['chair', 'first', 'second'].map(id => [id, { name: id, model: 'fixture:test',
      config: { toolMode: 'selected', tools: [] } }]),
  )));
  await fs.writeFile(path.join(dataDir, 'providers.json'), JSON.stringify({ providers: [{
    id: 'fixture', baseUrl: 'https://convection-settlement.test/v1', models: ['test'], nativeMode: 'text',
  }] }));
  const feature = createConvectionFeature({ dataDir });
  const session = await feature.sessions.create({ chairAgentId: 'chair', participantAgentIds: ['first', 'second'] });
  const router = new CollaborationRouter([feature.module]);
  return { feature, session, router };
}

function providerFailure() {
  return new Response(JSON.stringify({ error: { message: 'fixture model failed' } }), { status: 400 });
}

function providerAnswer() {
  const chunk = JSON.stringify({ choices: [{ delta: { content: '<answer>已核验</answer>' }, finish_reason: 'stop' }] });
  return new Response(`data: ${chunk}\n\ndata: [DONE]\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
}
