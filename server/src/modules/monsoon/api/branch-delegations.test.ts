import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Fastify from 'fastify';
import { CollaborationRouter } from '../../../engine/collaboration/router.js';
import { createDelegationEngine } from '../../../engine/delegation/public.js';
import { snapshotDelegationHistory } from '../../../services/delegation-activity.js';
import { createMonsoonFeature } from './factory.js';
import { registerMonsoonSessions } from './sessions.js';

test('a fork keeps a frozen delegation and its reports after source deletion, with no active delegation of its own', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'monsoon-branch-delegation-'));
  const app = Fastify();
  const owner = { agentId: 'agent-fixture', sessionId: 'source' };
  let calls = 0;
  const engine = createDelegationEngine({ dataDir, async run(turn) {
    calls++;
    await turn.report({ kind: 'delivery', text: 'Fixture delivery', receiptIds: ['fixture-receipt'] });
  } });
  t.after(async () => { await app.close(); await engine.dispose(); await fs.rm(dataDir, { recursive: true, force: true }); });
  const feature = createMonsoonFeature({ dataDir, branchDelegations: async scope =>
    (await engine.list(scope)).map(record => snapshotDelegationHistory(record, new Map())) });
  registerMonsoonSessions(app, new CollaborationRouter([feature.module]));
  const timestamp = new Date().toISOString();
  const original = await engine.create(owner, { feature: 'cyclone', objective: 'Fixture objective' });
  await engine.wait(owner, original.id, { afterRevision: original.revision, timeoutMs: 2000 });
  const receipt = await engine.inspect(owner, original.id);
  assert.equal(receipt.status, 'delivery');
  await feature.sessions.create({ agentId: owner.agentId, id: owner.sessionId, createdAt: timestamp,
    updatedAt: timestamp, agentName: 'Fixture', title: 'Original', model: '', systemPrompt: '',
    messages: [{ role: 'assistant', id: 'message-one', content: 'Done', timestamp, toolSteps: [{
      tool: 'start_delegation', status: 'done', args: { feature: 'cyclone' }, result: JSON.stringify({ id: original.id }),
    }] }] });
  const base = '/sessions/' + owner.agentId + '/';
  const fork = await app.inject({ method: 'POST', url: base + 'source/branch', payload: { targetId: 'branch-one' } });
  assert.equal(fork.statusCode, 201, fork.body);
  await engine.accept(owner, original.id);
  assert.equal((await app.inject({ method: 'DELETE', url: base + 'source' })).statusCode, 200);
  async function history(id: string) {
    const response = await app.inject(base + id);
    assert.equal(response.statusCode, 200, response.body);
    const session = response.json();
    const [record] = session.inheritedDelegations;
    assert.equal(record.objective, 'Fixture objective');
    assert.equal(record.status, 'delivery');
    assert.equal(record.reports[0].text, 'Fixture delivery');
    assert.notEqual(record.reports[0].id, receipt.reports[0]!.id);
    assert.notEqual(record.reports[0].receiptIds[0], 'fixture-receipt');
    assert.equal(record.activity.find((e: { stage: string }) => e.stage === 'delivery').collaborationId, record.id);
    assert.equal(JSON.parse(session.messages[0].toolSteps[0].result).id, record.id);
    assert.deepEqual(await engine.list({ agentId: owner.agentId, sessionId: id }), []);
    return record.id;
  }
  const first = await history('branch-one');
  assert.notEqual(first, original.id);
  const second = await app.inject({ method: 'POST', url: base + 'branch-one/branch', payload: { targetId: 'branch-two' } });
  assert.equal(second.statusCode, 201, second.body);
  assert.notEqual(await history('branch-two'), first);
  assert.equal(calls, 1);
});
