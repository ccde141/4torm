import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDelegationEngine } from './public.js';
import { createDelegationObservation } from './observation.js';

test('observation preserves completed calls and never wakes, acknowledges or changes a record', async t => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'coordinator-observation-'));
  const engine = createDelegationEngine({ dataDir, run: async turn => { await turn.report({ kind: 'delivery', text: '交付' }); } });
  t.after(async () => { await engine.dispose(); await rm(dataDir, { recursive: true, force: true }); });
  const owner = { agentId: 'a', sessionId: 's' };
  const created = await engine.create(owner, { feature: 'cyclone', objective: 'test' });
  await engine.wait(owner, created.id, { afterRevision: 0, timeoutMs: 5000 });
  const accepted = await engine.accept(owner, created.id);
  const view = createDelegationObservation(dataDir);
  assert.equal((await view.list('cyclone'))[0].status, 'completed');
  assert.deepEqual(await view.list('tradewind'), []);
  assert.equal(await view.read('tradewind', created.id), null);
  assert.deepEqual(await view.read('cyclone', created.id), accepted);
  assert.deepEqual(await engine.inspect(owner, created.id), accepted);
});
