import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createDelegationEngine, type DelegationOptions, type DelegationRecord, type DelegationStatus,
  type DelegationTurn, type FeatureDelegationOwner } from './public.js';

const owner = { agentId: 'monsoon', sessionId: 'original-session' };
const anotherOwner = { ...owner, sessionId: 'other-session' };
const target = { feature: 'custom-feature', objective: 'Inspect existing results' };

function gate() {
  let open!: () => void;
  const promise = new Promise<void>(resolve => { open = resolve; });
  return { promise, open };
}

async function fixture(t: TestContext, run: DelegationOptions['run']) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-delegation-'));
  const engines = [] as ReturnType<typeof createDelegationEngine>[];
  const start = (runner = run) => {
    const engine = createDelegationEngine({ dataDir, run: runner });
    engines.push(engine);
    return engine;
  };
  t.after(async () => {
    await Promise.all(engines.map(engine => engine.dispose()));
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  return { dataDir, start, engine: start() };
}

async function eventually<T>(operation: () => Promise<T>, predicate: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 2000;
  for (;;) {
    const answer = await operation();
    if (predicate(answer)) return answer;
    assert.ok(Date.now() < deadline, `Condition not met: ${JSON.stringify(answer)}`);
    await delay(5);
  }
}

function untilStatus(operation: () => Promise<DelegationRecord>, status: DelegationStatus) {
  return eventually(operation, item => item.status === status);
}

test('demand create is idempotent inside one owner and opaque handles enforce ownership', async t => {
  const runs: string[] = [];
  const { dataDir, engine } = await fixture(t, async turn => { runs.push(turn.record.id); });
  const input = { ...target, requestId: 'request-1' };
  const observedDispatched: string[] = [];
  t.after(engine.subscribeObserved(owner, ({ record }) => {
    if (record.revision === 1) observedDispatched.push(record.id);
  }));
  const records = await Promise.all([engine.create(owner, input), engine.create(owner, { ...input, initiator: owner })]);
  const { id } = records[0];
  assert.equal(records[1].id, id);
  assert.deepEqual(observedDispatched, [id]);
  const legacyKey = JSON.stringify([JSON.stringify([owner.agentId, owner.sessionId]), input.requestId]);
  assert.equal(id, `d-${createHash('sha256').update(legacyKey).digest('hex')}`);
  await untilStatus(() => engine.inspect(owner, id), 'waiting');
  const stored = JSON.parse(await fs.readFile(path.join(dataDir, 'runtime', 'delegations', `${id}.json`), 'utf-8'));
  assert.equal(stored.version, 1);
  assert.deepEqual(stored.owner, owner);
  assert.equal(Object.hasOwn(stored, 'initiator'), false);
  assert.deepEqual(runs, [id]);
  await assert.rejects(engine.create(owner, { ...input, objective: 'different' }), { message: '这次发起请求已绑定到另一项目标' });
  await assert.rejects(engine.inspect(anotherOwner, id), { message: '找不到委托' });
  await assert.rejects(engine.inspect(owner, '../runtime'), { message: '找不到委托' });
  await assert.rejects(engine.instruct(anotherOwner, id, { text: 'Forged' }), { message: '找不到委托' });
  const other = await engine.create(anotherOwner, input);
  assert.notEqual(other.id, id);
  await untilStatus(() => engine.inspect(anotherOwner, other.id), 'waiting');
  assert.deepEqual((await engine.list(owner)).map(record => record.id), [id]);
});

test('origin and recipient can observe durable reports while only the recipient is woken and can acknowledge', async t => {
  const initiator: FeatureDelegationOwner = {
    feature: 'scheduler', actor: { type: 'system', id: 'tick' }, scopeId: 'tick-1',
  };
  const recipient: FeatureDelegationOwner = {
    feature: 'research', actor: { type: 'agent', id: 'owner' }, scopeId: 'run-1',
  };
  const otherParticipants: FeatureDelegationOwner[] = [
    initiator,
    { ...recipient, feature: 'another-feature' },
    { ...recipient, actor: { ...recipient.actor, type: 'human' } },
    { ...recipient, actor: { ...recipient.actor, id: 'another-agent' } },
    { ...recipient, scopeId: 'another-run' },
  ];
  const { engine, start } = await fixture(t, async turn => {
    await turn.report({ kind: 'information', text: 'Started' });
    await turn.report({ kind: 'delivery', text: 'Completed' });
  });
  const notices: Array<{ kind: string; wake: boolean }> = [];
  t.after(engine.subscribe(recipient, ({ report, wake }) => {
    if (report) notices.push({ kind: report.kind, wake });
  }));
  const unrelatedNotices: string[] = [];
  for (const participant of otherParticipants) {
    t.after(engine.subscribe(participant, ({ record }) => { unrelatedNotices.push(record.id); }));
    if (participant !== initiator) {
      t.after(engine.subscribeObserved(participant, ({ record }) => { unrelatedNotices.push(record.id); }));
    }
  }
  const observations = [initiator, recipient].map(observer => {
    const reports: typeof notices = [];
    t.after(engine.subscribeObserved(observer, ({ report, wake }) => {
      if (report) reports.push({ kind: report.kind, wake });
    }));
    return reports;
  });
  const input = { ...target, requestId: 'feature-delegation', initiator };
  const { id } = await engine.create(recipient, input);
  const { record, wake } = await engine.wait(recipient, id, { afterRevision: 0, timeoutMs: 500 });
  assert.equal(wake, true);
  assert.deepEqual(record.owner, recipient);
  assert.deepEqual(record.initiator, initiator);
  assert.deepEqual(notices, [{ kind: 'information', wake: false }, { kind: 'delivery', wake: true }]);
  for (const reports of observations) {
    assert.deepEqual(reports, [{ kind: 'information', wake: false }, { kind: 'delivery', wake: false }]);
  }
  assert.deepEqual(unrelatedNotices, []);
  const revision = record.reports[1].wakeRevision!;
  for (const participant of otherParticipants) {
    assert.deepEqual(await engine.list(participant), []);
    assert.deepEqual(await engine.listObserved(participant), participant === initiator ? [record] : []);
    await assert.rejects(engine.inspect(participant, id), /找不到委托/);
    await assert.rejects(engine.acknowledge(participant, id, revision), /找不到委托/);
  }
  const acknowledged = await engine.acknowledge(recipient, id, revision);
  await engine.dispose();
  const restored = start();
  assert.deepEqual(await restored.list(recipient), [acknowledged]);
  assert.deepEqual(await restored.listObserved(recipient), [acknowledged]);
  assert.deepEqual(await restored.listObserved(initiator), [acknowledged]);
  assert.deepEqual(await restored.create(recipient, input), acknowledged);
  await assert.rejects(restored.create(recipient, { ...input, initiator: recipient }), /已绑定到其他发起方/);
  assert.notEqual((await restored.create({ ...recipient, scopeId: 'run-2' }, input)).id, id);
});

test('delegation creation rejects invalid participant shapes', async t => {
  const { engine } = await fixture(t, async () => {});
  const incomplete: FeatureDelegationOwner = {
    feature: 'research', actor: { type: 'agent', id: 'owner' }, scopeId: ' ',
  };
  await assert.rejects(engine.create(incomplete, target), /委托参与方身份无效/);
  await assert.rejects(engine.create(owner, { ...target, initiator: incomplete }), /委托参与方身份无效/);
  assert.deepEqual(await engine.listOpen(), []);
});

test('inspect waits for a same-ID durable replacement before reading the delegation', async t => {
  const { dataDir, engine } = await fixture(t, async () => {});
  const { id } = await engine.create(owner, target);
  await untilStatus(() => engine.inspect(owner, id), 'waiting');
  const file = path.join(dataDir, 'runtime', 'delegations', `${id}.json`);
  const replacing = gate();
  const finishReplacement = gate();
  let replacementPending = false;
  const rename = fs.rename;
  const readFile = fs.readFile;
  t.mock.method(fs, 'rename', async (source: string, destination: string) => {
    if (destination !== file) return rename(source, destination);
    replacementPending = true;
    replacing.open();
    await finishReplacement.promise;
    try { await rename(source, destination); }
    finally { replacementPending = false; }
  });
  t.mock.method(fs, 'readFile', async (...args: Parameters<typeof fs.readFile>) => {
    // Simulate the transient missing destination observed during Windows replacement.
    if (replacementPending && args[0] === file) throw Object.assign(new Error('missing during replacement'), { code: 'ENOENT' });
    return readFile(...args);
  });
  const pausing = engine.pause(owner, id);
  try {
    await Promise.race([replacing.promise, pausing.then(() => assert.fail('fixture did not pause the replacement'))]);
    const observation = Promise.all([engine.inspect(owner, id), pausing]);
    void observation.catch(() => {});
    await new Promise<void>(resolve => setImmediate(resolve));
    finishReplacement.open();
    const [observed, committed] = await observation;
    assert.equal(committed.status, 'paused');
    assert.deepEqual(observed, committed);
  } finally {
    finishReplacement.open();
    await pausing;
  }
});

test('a session-owned delegation with a distinct initiator stays out of the legacy record directory', async t => {
  const { dataDir, engine, start } = await fixture(t, async () => {});
  const initiator: FeatureDelegationOwner = {
    feature: 'scheduler', actor: { type: 'system', id: 'tick' }, scopeId: 'run-1',
  };
  const input = { ...target, requestId: 'create-once' };
  const created = await engine.create(owner, { ...input, initiator });
  const oldRecord = await engine.create(anotherOwner, input);
  const settled = await untilStatus(() => engine.inspect(owner, created.id), 'waiting');
  await untilStatus(() => engine.inspect(anotherOwner, oldRecord.id), 'waiting');
  await engine.dispose();
  const restored = start();
  assert.deepEqual(await restored.create(owner, { ...input, initiator }), settled);
  await assert.rejects(restored.create(owner, input), /已绑定到其他发起方/);
  assert.deepEqual(await fs.readdir(path.join(dataDir, 'runtime', 'delegations')), [`${oldRecord.id}.json`]);
  assert.deepEqual(await fs.readdir(path.join(dataDir, 'runtime', 'delegation-participants')), [`${created.id}.json`]);
});

test('a duplicate file in the participant directory cannot hide behind a valid legacy record', async t => {
  const { dataDir, engine, start } = await fixture(t, async () => {});
  const { id } = await engine.create(owner, target);
  await untilStatus(() => engine.inspect(owner, id), 'waiting');
  await engine.dispose();
  const unrelatedFile = path.join(dataDir, 'runtime', 'delegation-participants', `${id}.json`);
  const malformed = '{"version":1';
  await fs.writeFile(unrelatedFile, malformed);
  await assert.rejects(start().inspect(owner, id), { message: `委托 ${id} 的持久化记录损坏` });
  assert.equal(await fs.readFile(unrelatedFile, 'utf-8'), malformed);
});

test('organize reserves creation once and keeps the original request idempotent across binding and reload', async t => {
  let calls = 0;
  const { engine, start } = await fixture(t, async turn => {
    calls++;
    await assert.rejects(turn.bindResource('invented', true), /没有待登记的新建记录/);
    const attempts = await Promise.allSettled([turn.reserveResourceCreation(), turn.reserveResourceCreation()]);
    assert.deepEqual(attempts.map(result => result.status).sort(), ['fulfilled', 'rejected']);
    const reserved = await engine.inspect(owner, turn.record.id);
    assert.equal(reserved.resourceCreationPending, true);
    assert.equal(reserved.selectedResourceId, undefined);
    await assert.rejects(turn.bindResource('unverified'), /创建结果待核对/);
    await turn.bindResource('new-workshop', true);
    await turn.bindResource('new-workshop');
    await assert.rejects(turn.bindResource('other'), /已绑定其他资源/);
    await assert.rejects(turn.reserveResourceCreation(), /已绑定/);
    await turn.report({ kind: 'delivery', text: 'New workshop created' });
  });
  const input = { ...target, access: 'organize' as const, actions: ['create_fixture'], requestId: 'once' };
  const { id } = await engine.create(owner, input);
  const settled = await untilStatus(() => engine.inspect(owner, id), 'delivery');
  assert.equal(settled.resourceId, undefined);
  assert.equal(settled.selectedResourceId, 'new-workshop');
  assert.equal(settled.resourceCreationPending, undefined);
  assert.deepEqual(await engine.create(owner, input), settled);
  await assert.rejects(engine.create(owner, { ...input, resourceId: 'new-workshop' }), /不同的委托权限范围/);
  await engine.dispose();
  const restored = start();
  assert.deepEqual(await restored.create(owner, input), settled);
  assert.equal(calls, 1);
});

test('new instructions serialize, supersede late decisions and retain dispatched tool results', async t => {
  const old = gate();
  const oldStarted = gate();
  const turns: DelegationTurn[] = [];
  const { engine } = await fixture(t, async turn => {
    turns.push(turn);
    if (turn.generation === 1) {
      oldStarted.open();
      return old.promise;
    }
    await turn.report({ kind: 'delivery', text: 'New objective finished', receiptIds: ['r-new'] });
  });
  const created = await engine.create(owner, target);
  await oldStarted.promise;
  const [first, second] = await Promise.all([
    engine.instruct(owner, created.id, { text: 'New scope', requestId: 'first' }),
    engine.instruct(owner, created.id, { text: 'Answer to a detail', requestId: 'second' }),
  ]);
  assert.equal(first.generation, 2);
  assert.equal(second.generation, 3);
  assert.equal((await engine.instruct(owner, created.id, { text: 'New scope', requestId: 'first' })).generation, 3);
  assert.equal(turns[0].signal.aborted, true);
  await assert.rejects(turns[0].guard(), { message: '委托此轮执行已结束或被新指令替代' });
  await assert.rejects(turns[0].report({ kind: 'delivery', text: 'Late delivery' }), { message: '委托此轮执行已结束或被新指令替代' });
  await turns[0].remember({ tool: 'start', summary: 'First tool actually completed' });
  old.open();
  const { record, wake } = await engine.wait(owner, created.id, { afterRevision: 0, timeoutMs: 500 });
  assert.equal(wake, true);
  assert.equal(record.status, 'delivery');
  assert.deepEqual(turns.map(turn => turn.generation), [1, 3]);
  assert.deepEqual(turns[1].record.commands.map(command => command.text), ['New scope', 'Answer to a detail']);
  assert.equal(turns[1].record.toolResults[0].generation, 1);
  assert.equal(turns[1].record.toolResults[0].summary, 'First tool actually completed');
  assert.deepEqual(record.reports.map(report => report.receiptIds), [['r-new']]);
  const revision = record.reports[0].wakeRevision!;
  await assert.rejects(engine.acknowledge(owner, created.id, revision + 1));
  assert.equal((await engine.acknowledge(owner, created.id, revision)).acknowledgedRevision, revision);
  const duplicate = await engine.wait(owner, created.id, { afterRevision: 0, timeoutMs: 20 });
  assert.equal(duplicate.wake, false);
  assert.equal(duplicate.timedOut, true);
  assert.equal(await engine.accept(owner, created.id).then(record => record.status), 'completed');
  assert.deepEqual(await engine.listOpen(), []);
});

test('information updates observers without waking or ending a revision wait', async t => {
  const reported = gate();
  const proceed = gate();
  const { engine } = await fixture(t, async turn => {
    await turn.report({ kind: 'information', text: 'Still working' });
    reported.open();
    await proceed.promise;
    await turn.report({ kind: 'question', text: 'Which result is expected?' });
  });
  const notices: Array<{ kind: string; wake: boolean }> = [];
  const unsubscribe = engine.subscribe(owner, notice => {
    if (notice.report) notices.push({ kind: notice.report.kind, wake: notice.wake });
  });
  t.after(unsubscribe);
  const created = await engine.create(owner, target);
  await reported.promise;
  const first = await engine.wait(owner, created.id, { afterRevision: 0, timeoutMs: 25 });
  assert.equal(first.timedOut, true);
  assert.equal(first.wake, false);
  assert.equal(first.record.reports[0].kind, 'information');
  assert.equal(first.record.reports[0].wakeRevision, undefined);
  assert.equal(first.record.status, 'running');
  const second = engine.wait(owner, created.id, { afterRevision: 0, timeoutMs: 2_000 });
  proceed.open();
  const result = await second;
  assert.equal(result.record.status, 'question');
  assert.equal(result.wake, true);
  assert.deepEqual(notices, [{ kind: 'information', wake: false }, { kind: 'question', wake: true }]);
  const cancelled = new AbortController();
  const pending = engine.wait(owner, created.id, { afterRevision: result.record.revision, signal: cancelled.signal });
  cancelled.abort(new Error('user cancelled'));
  await assert.rejects(pending, { message: 'user cancelled' });
});

test('running signals coalesce after natural wait while question retains priority', async t => {
  const firstStarted = gate();
  const finishFirst = gate();
  const turns: DelegationTurn[] = [];
  const { engine } = await fixture(t, async turn => {
    turns.push(turn);
    if (turn.generation === 1) {
      firstStarted.open();
      return finishFirst.promise;
    }
    await turn.report({ kind: 'question', text: 'Clarify' });
  });
  const { id } = await engine.create(owner, target);
  await firstStarted.promise;
  const signals = await Promise.all([
    engine.wake(id, { sourceId: 's1', text: 'First fact', receiptIds: ['r1'] }),
    engine.wake(id, { sourceId: 's2', text: 'Second fact', receiptIds: ['r2'] }),
  ]);
  assert.ok(signals.every(record => record.status === 'running' && record.generation === 1));
  await turns[0].guard();
  finishFirst.open();
  await untilStatus(() => engine.inspect(owner, id), 'question');
  assert.deepEqual(turns.map(turn => turn.generation), [1, 2]);
  assert.deepEqual(turns[1].record.events.map(event => event.receiptIds), [['r1'], ['r2']]);
  const question = await engine.wake(id, { sourceId: 's3', text: 'Fact during question' });
  const duplicate = await engine.wake(id, { sourceId: 's3', text: 'Fact during question' });
  const staleFailure = await engine.fail(id, { sourceId: 's4', text: 'Prior generation failed', generation: 1 });
  assert.equal(question.status, 'question');
  assert.equal(duplicate.revision, question.revision);
  assert.equal(staleFailure.status, 'question');
  assert.equal(staleFailure.events.at(-1)?.generation, 1);
  assert.equal(staleFailure.reports.length, 1);
});

test('confirmed failure while paused is durable, and resume releases the same report', async t => {
  const { engine } = await fixture(t, async () => {});
  const { id } = await engine.create(owner, target);
  await untilStatus(() => engine.inspect(owner, id), 'waiting');
  await engine.pause(owner, id);
  const paused = await engine.fail(id, { sourceId: 'worker-dead', text: 'Worker exited' });
  assert.equal(paused.status, 'paused');
  assert.equal(paused.reports[0].wakeRevision, undefined);
  const waiting = await engine.wait(owner, id, { afterRevision: 0, timeoutMs: 20 });
  assert.equal(waiting.timedOut, true);
  const resumed = await engine.resume(owner, id);
  assert.equal(resumed.status, 'failed');
  assert.equal(resumed.reports[0].id, paused.reports[0].id);
  assert.equal(resumed.reports[0].wakeRevision, resumed.revision);
  assert.equal((await engine.wait(owner, id, { afterRevision: paused.revision })).wake, true);
});

test('an in-flight report commits without waking over a pause in the same generation', async t => {
  const active = gate();
  const finish = gate();
  const { engine } = await fixture(t, async turn => {
    active.open();
    await finish.promise;
    await turn.report({ kind: 'question', text: 'Previously authorized question' });
  });
  const { id } = await engine.create(owner, target);
  await active.promise;
  await engine.pause(owner, id);
  finish.open();
  const paused = await eventually(() => engine.inspect(owner, id), record => record.reports.length === 1);
  assert.equal(paused.status, 'paused');
  assert.equal(paused.reports[0].wakeRevision, undefined);
  const resumed = await engine.resume(owner, id);
  assert.equal(resumed.status, 'question');
  assert.equal(resumed.reports[0].id, paused.reports[0].id);
  assert.equal(resumed.reports[0].wakeRevision, resumed.revision);
});

test('restart preserves downstream waits, quarantines interrupted rounds and does not replay', async t => {
  const firstStarted = gate();
  const { engine, start } = await fixture(t, async turn => {
    if (turn.record.objective !== 'Interrupted') return;
    await turn.checkpoint(turn.record.revision, { summary: 'Prior phase verified', nextStep: 'Check the next receipt' });
    firstStarted.open();
    await new Promise<void>(resolve => turn.signal.addEventListener('abort', () => resolve(), { once: true }));
  });
  const waiting = await engine.create(owner, { ...target, objective: 'Waiting' });
  await untilStatus(() => engine.inspect(owner, waiting.id), 'waiting');
  const interrupted = await engine.create(owner, { ...target, objective: 'Interrupted' });
  await firstStarted.promise;
  await engine.dispose();
  const restarted: string[] = [];
  const next = start(async turn => {
    restarted.push(turn.record.id);
    await turn.report({ kind: 'delivery', text: 'Downstream restored' });
  });
  await next.initialize();
  assert.equal((await next.inspect(owner, waiting.id)).status, 'waiting');
  const recovered = await next.wait(owner, interrupted.id, { afterRevision: 0, timeoutMs: 500 });
  assert.equal(recovered.record.status, 'failed');
  assert.equal(recovered.wake, true);
  assert.ok(recovered.record.contextBaseRevision);
  assert.deepEqual(recovered.record.contextSummary, { summary: 'Prior phase verified', nextStep: 'Check the next receipt' });
  assert.deepEqual(restarted, []);
  await next.wake(waiting.id, { sourceId: 'restored', text: 'Downstream confirmed' });
  await untilStatus(() => next.inspect(owner, waiting.id), 'delivery');
  assert.deepEqual(restarted, [waiting.id]);
  await next.instruct(owner, interrupted.id, { text: 'Resume with the saved checkpoint' });
  await untilStatus(() => next.inspect(owner, interrupted.id), 'delivery');
  assert.deepEqual(restarted, [waiting.id, interrupted.id]);
});

test('shutdown drains actual tool outcomes before returning without replaying a decision', async t => {
  const started = gate();
  const close = gate();
  const { engine, start } = await fixture(t, async turn => {
    started.open();
    await close.promise;
    await turn.remember({ tool: 'execute', summary: 'Dispatched call returned' });
  });
  const { id } = await engine.create(owner, target);
  await started.promise;
  const waiter = engine.wait(owner, id, { afterRevision: 0 });
  let drained = false;
  const closed = engine.dispose().then(() => { drained = true; });
  await assert.rejects(waiter, { message: '委托引擎已关闭' });
  assert.equal(drained, false);
  close.open();
  await closed;
  const next = start(async () => { throw new Error('Cannot replay a shutdown round'); });
  const record = await next.inspect(owner, id);
  assert.equal(record.status, 'failed');
  assert.equal(record.toolResults[0].summary, 'Dispatched call returned');
});

test('acceptance keeps its original timestamp and revision after report acknowledgement', async t => {
  const { engine, start } = await fixture(t, async turn => { await turn.report({ kind: 'delivery', text: 'Ready' }); });
  const { id } = await engine.create(owner, target);
  const { record } = await engine.wait(owner, id, { afterRevision: 0, timeoutMs: 1000 });
  const accepted = await engine.accept(owner, id);
  assert.ok(accepted.acceptance);
  assert.equal(accepted.acceptance.revision, accepted.revision);
  assert.ok(Number.isFinite(Date.parse(accepted.acceptance.timestamp)));
  const acknowledged = await engine.acknowledge(owner, id, record.reports[0].wakeRevision!);
  assert.ok(acknowledged.revision > accepted.revision);
  assert.deepEqual(acknowledged.acceptance, accepted.acceptance);
  await engine.dispose();
  assert.deepEqual((await start().inspect(owner, id)).acceptance, accepted.acceptance);
});

test('a corrupted durable record is reported and preserved', async t => {
  const { dataDir, engine, start } = await fixture(t, async () => {});
  const { id } = await engine.create(owner, target);
  await untilStatus(() => engine.inspect(owner, id), 'waiting');
  await engine.dispose();
  const file = path.join(dataDir, 'runtime', 'delegations', `${id}.json`);
  const bad = '{"version":1';
  await fs.writeFile(file, bad);
  await assert.rejects(start().initialize(), { message: `委托 ${id} 的持久化记录损坏` });
  assert.equal(await fs.readFile(file, 'utf-8'), bad);
});
