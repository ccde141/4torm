import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { createDelegationEngine, type DelegationHandoffInput } from './public.js';

const owner = { agentId: 'monsoon', sessionId: 'source-session' };
const other = { ...owner, sessionId: 'other-session' };
const createInput = { feature: 'source-area', objective: 'Produce and transfer a checked artifact' };
const transfer: DelegationHandoffInput = {
  handoffId: 'handoff-1',
  source: { feature: createInput.feature, receiptId: 'source-receipt', artifactId: 'artifact', revision: 'artifact-r1' },
  target: { feature: 'target-area', resourceId: 'workflow-a' },
};
const targetRun = { operationId: 'workflow-a', runId: 'run-1' };

async function setup(t: TestContext) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-handoffs-'));
  const engines: ReturnType<typeof createDelegationEngine>[] = [];
  function start() {
    const engine = createDelegationEngine({ dataDir: dir, async run(turn) {
      await turn.report({ kind: 'delivery', text: 'Source checked', receiptIds: [transfer.source.receiptId] });
    } });
    engines.push(engine);
    return engine;
  }
  t.after(async () => {
    await Promise.all(engines.map(engine => engine.dispose()));
    await fs.rm(dir, { recursive: true, force: true });
  });
  const engine = start();
  async function sourceReady() {
    const { id } = await engine.create(owner, createInput);
    const { record } = await engine.wait(owner, id, { afterRevision: 0, timeoutMs: 1000 });
    assert.equal(record.status, 'delivery');
    return record;
  }
  return { dir, start, engine, sourceReady };
}

test('the create request freezes exact scoped resources and actions without broadening on retry', async t => {
  const { engine } = await setup(t);
  const actions = ['view', 'update'];
  const input = { ...createInput, requestId: 'fixed', access: 'configure' as const, resourceId: 'workshop-a', actions };
  const creating = engine.create(owner, input);
  actions.push('ungranted');
  const created = await creating;
  assert.deepEqual(created.actions, ['update', 'view']);
  assert.equal((await engine.create(owner, { ...input, actions: ['view', 'update', 'view'] })).id, created.id);
  await assert.rejects(engine.create(owner, input), /不同的委托权限范围/);
  await assert.rejects(engine.create(owner, { ...input, actions: created.actions, resourceId: 'workshop-b' }), /不同的委托权限范围/);
  await assert.rejects(engine.create(owner, { ...input, actions: created.actions, access: 'inspect' }), /不同的委托权限范围/);
  await assert.rejects(engine.create(owner, { ...input, resourceId: undefined }), /配置请求必须指定资源/);
  await engine.wait(owner, created.id, { afterRevision: 0, timeoutMs: 1000 });
  assert.equal((await engine.inspect(owner, created.id)).access, 'configure');
});

test('old stored records load with no grant or handoff changes', async t => {
  const { dir, engine, sourceReady, start } = await setup(t);
  const { id } = await sourceReady();
  await engine.dispose();
  const file = path.join(dir, 'runtime', 'delegations', `${id}.json`);
  const old = JSON.parse(await fs.readFile(file, 'utf-8'));
  delete old.handoffs;
  await fs.writeFile(file, JSON.stringify(old));
  const record = await start().inspect(owner, id);
  assert.deepEqual(record.handoffs, []);
  assert.equal(record.access, undefined);
  assert.equal(record.actions, undefined);
  assert.equal(record.revision, old.revision);
});

test('one original owner can claim once, link a verifiable target, and accept only after completion', async t => {
  const { engine, sourceReady } = await setup(t);
  const source = await sourceReady();
  const { id } = source;
  await assert.rejects(engine.claimHandoff(other, id, transfer), /找不到委托/);
  const claims = await Promise.all(Array.from({ length: 3 }, () => engine.claimHandoff(owner, id, transfer)));
  assert.equal(claims.filter(result => result.claimed).length, 1);
  assert.equal(claims[0].handoff.status, 'reserved');
  await assert.rejects(engine.claimHandoff(owner, id, { ...transfer, handoffId: 'changed-key' }), /请沿原标识/);
  await assert.rejects(engine.claimHandoff(owner, id, { ...transfer, handoffId: 'another-receipt',
    source: { ...transfer.source, receiptId: 'refreshed' } }), /请沿原标识/);
  await assert.rejects(engine.claimHandoff(owner, id, { ...transfer, target: { ...transfer.target, resourceId: 'workflow-b' } }), /不同来源或目标/);
  await assert.rejects(engine.accept(owner, id), /尚未成功结算/);
  await assert.rejects(engine.recordHandoffOperation(other, id, transfer.handoffId, targetRun), /找不到委托/);
  await assert.rejects(engine.finishHandoff(owner, id, transfer.handoffId, { status: 'completed', receiptId: 'forged' }), /经核验回执/);
  const running = await engine.recordHandoffOperation(owner, id, transfer.handoffId, targetRun);
  assert.equal(running.status, 'running');
  assert.deepEqual(running.operation, targetRun);
  await assert.rejects(engine.recordHandoffOperation(owner, id, transfer.handoffId, { ...targetRun, runId: 'another' }), /另一目标运行/);
  await assert.rejects(engine.finishHandoff(owner, id, transfer.handoffId, { status: 'completed' }), /经核验回执/);
  await engine.acknowledge(owner, id, source.reports[0].wakeRevision!);
  const awaitingDecision = engine.wait(owner, id, { afterRevision: source.revision, timeoutMs: 1000 });
  await engine.reportHandoffWaiting(owner, id, transfer.handoffId, 'verified-waiting-receipt', 'Awaiting human review');
  const pausedAtGate = await awaitingDecision;
  assert.equal(pausedAtGate.wake, true);
  assert.equal(pausedAtGate.record.status, 'delivery');
  assert.equal(pausedAtGate.record.handoffs[0].status, 'running');
  assert.equal(pausedAtGate.record.reports.at(-1)?.kind, 'question');
  await engine.reportHandoffWaiting(owner, id, transfer.handoffId, 'verified-waiting-receipt', 'Duplicate');
  assert.equal((await engine.inspect(owner, id)).revision, pausedAtGate.record.revision);
  await assert.rejects(engine.accept(owner, id), /尚未成功结算/);
  const waiting = engine.wait(owner, id, { afterRevision: pausedAtGate.record.revision, timeoutMs: 1000 });
  const finish = { status: 'completed' as const, receiptId: 'verified-target-receipt' };
  await engine.finishHandoff(owner, id, transfer.handoffId, finish);
  const { record, wake } = await waiting;
  assert.equal(wake, true);
  assert.equal(record.status, 'delivery');
  assert.equal(record.reports.at(-1)?.handoffId, transfer.handoffId);
  assert.equal(record.reports.at(-1)?.sourceFeature, transfer.target.feature);
  assert.deepEqual(record.reports.at(-1)?.receiptIds, ['verified-target-receipt']);
  await engine.finishHandoff(owner, id, transfer.handoffId, finish);
  assert.equal((await engine.inspect(owner, id)).revision, record.revision);
  assert.equal((await engine.accept(owner, id)).status, 'completed');
});

test('interrupted claim is held for verification, never replayed, and a known target run survives restart', async t => {
  const { engine, sourceReady, start } = await setup(t);
  const { id } = await sourceReady();
  await engine.claimHandoff(owner, id, transfer);
  await engine.dispose();
  const second = start();
  const restarted = await second.inspect(owner, id);
  assert.equal(restarted.handoffs[0].status, 'unconfirmed');
  assert.equal(restarted.reports.at(-1)?.kind, 'failure');
  assert.equal(restarted.reports.at(-1)?.handoffId, transfer.handoffId);
  const uncertain = restarted.handoffs[0];
  assert.equal((await second.claimHandoff(owner, id, transfer, uncertain.revision)).claimed, false);
  await assert.rejects(second.finishHandoff(owner, id, transfer.handoffId, {
    status: 'failed', startRejectionCode: 'START_REJECTED', message: 'Checked after restore',
  }), /只有启动前明确拒绝/);
  await assert.rejects(second.claimHandoff(owner, id, { ...transfer, handoffId: 'new-key' }), /请沿原标识/);
  await assert.rejects(second.accept(owner, id), /尚未成功结算/);
  await second.recordHandoffOperation(owner, id, transfer.handoffId, targetRun);
  await second.dispose();
  const third = start();
  const current = await third.inspect(owner, id);
  assert.equal(current.handoffs[0].status, 'running');
  assert.deepEqual(current.handoffs[0].operation, targetRun);
  assert.equal((await third.claimHandoff(owner, id, transfer)).claimed, false);
});

test('only the matching rejection revision can reclaim the original handoff', async t => {
  const { engine, sourceReady } = await setup(t);
  const { id } = await sourceReady();
  await engine.claimHandoff(owner, id, transfer);
  const finish = { status: 'failed' as const, startRejectionCode: 'START_REJECTED', message: 'No execution created' };
  const first = await engine.finishHandoff(owner, id, transfer.handoffId, finish);
  assert.equal((await engine.claimHandoff(owner, id, transfer)).claimed, false);
  assert.equal((await engine.claimHandoff(owner, id, transfer, first.revision)).claimed, true);
  const second = await engine.finishHandoff(owner, id, transfer.handoffId, finish);
  assert.equal((await engine.claimHandoff(owner, id, transfer, first.revision)).claimed, false);
  assert.equal((await engine.claimHandoff(owner, id, transfer, second.revision)).claimed, true);
  await engine.recordHandoffOperation(owner, id, transfer.handoffId, targetRun);
  await assert.rejects(engine.finishHandoff(owner, id, transfer.handoffId, finish), /只有启动前明确拒绝/);
});

test('a receiver failure blocks acceptance until a successful replacement of the same route', async t => {
  const { engine, sourceReady } = await setup(t);
  const { id } = await sourceReady();
  await engine.claimHandoff(owner, id, transfer);
  await engine.finishHandoff(owner, id, transfer.handoffId, { status: 'failed', message: 'Run was definitively not created' });
  await assert.rejects(engine.accept(owner, id), /尚未成功结算/);
  const retry = { ...transfer, handoffId: 'explicit-retry' };
  assert.equal((await engine.claimHandoff(owner, id, retry)).claimed, true);
  await engine.recordHandoffOperation(owner, id, retry.handoffId, targetRun);
  await engine.pause(owner, id);
  await engine.finishHandoff(owner, id, retry.handoffId, { status: 'completed', receiptId: 'success' });
  const paused = await engine.inspect(owner, id);
  const report = paused.reports.at(-1)!;
  assert.equal(paused.status, 'paused');
  assert.equal(report.wakeRevision, undefined);
  const resumed = await engine.resume(owner, id);
  assert.equal(resumed.status, 'delivery');
  assert.equal(resumed.reports.at(-1)?.id, report.id);
  assert.equal(resumed.reports.at(-1)?.wakeRevision, resumed.revision);
  assert.equal((await engine.accept(owner, id)).status, 'completed');
});
