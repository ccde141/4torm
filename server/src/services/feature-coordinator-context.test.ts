import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDelegationEngine } from '../engine/delegation/public.js';
import { prepareCoordinatorContext } from './feature-coordinator-context.js';

test('clear excludes late output from the superseded turn but retains the verified receipt and original journal', async t => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), '4torm-coordinator-clear-race-'));
  const running = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const owner = { agentId: 'season', sessionId: 'fixture' };
  let projected = '';
  const engine = createDelegationEngine({ dataDir, async run(turn) {
    if (turn.generation === 1) {
      running.resolve();
      await release.promise;
      await turn.remember({ tool: 'execute', summary: 'Late raw response from the previous direction' });
      return;
    }
    const { messages } = prepareCoordinatorContext(dataDir, 'fixture:model', turn, turn.record,
      [{ id: 'fixture-receipt', fact: { status: 'completed' } }], 'Serve this fixture.', {
        async call() { throw new Error('the projection does not issue a model request'); },
      });
    projected = messages.map(message => message.content).join('\n');
    await turn.report({ kind: 'delivery', text: 'Completed the replacement instruction' });
  } });
  t.after(async () => {
    release.resolve();
    await engine.dispose();
    await rm(dataDir, { recursive: true, force: true });
  });
  const created = await engine.create(owner, {
    feature: 'fixture', objective: 'Keep the goal', access: 'configure', resourceId: 'resource-1',
  });
  await running.promise;
  const replacement = await engine.instruct(owner, created.id, { text: 'New direction', contextMode: 'clear' });
  release.resolve();
  const { record } = await engine.wait(owner, created.id, { afterRevision: replacement.revision, timeoutMs: 2000 });
  assert.equal(record.status, 'delivery');
  assert.ok(record.toolResults[0].revision > replacement.revision);
  assert.match(record.toolResults[0].summary, /Late raw response/);
  assert.doesNotMatch(projected, /Late raw response/);
  assert.match(projected, /Keep the goal/);
  assert.match(projected, /New direction/);
  assert.match(projected, /resource-1/);
  assert.match(projected, /fixture-receipt/);
});
