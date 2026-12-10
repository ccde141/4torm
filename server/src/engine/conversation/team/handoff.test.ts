import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { TeamStore } from './store.js';
import { TeamRuntime } from './runtime.js';
import { createTeamHandoff } from './handoff.js';
import type { TeamActivityEvent } from './activity.js';

test('dispatch, received, context and acknowledgement form one trace without replaying work', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'team-activity-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new TeamStore(dir, { agentId: 'a', sessionId: 's' });
  const policy = { tools: [], skills: [], sandboxLevel: 'project' as const };
  const member = await store.create({ name: 'Review', mission: 'review', rolePrompt: '', taskContext: '', constraints: '', permissions: policy }, policy);
  let calls = 0;
  const runtime = new TeamRuntime(store, async () => { calls++; return 'Result'; });
  const events: TeamActivityEvent[] = [];
  const handoff = createTeamHandoff(runtime, event => events.push(event));
  const run = await runtime.dispatch(member.id, 'Inspect', policy, 'request-one');
  await runtime.wait();
  await handoff.notifications();
  assert.deepEqual(events.map(event => event.stage), ['dispatched', 'reported']);
  await Promise.all([handoff.inContext('main-one'), handoff.inContext('main-one')]);
  const report = (await store.read()).reports[0];
  await runtime.acknowledge([report.id]); await runtime.acknowledge([report.id]);
  await runtime.dispatch(member.id, 'Inspect', policy, 'request-one');
  assert.equal(calls, 1);
  assert.deepEqual(events.map(event => event.stage), ['dispatched', 'reported', 'injected', 'acknowledged']);
  assert.ok(events.every(event => event.memberId === member.id && event.runId === run.id));
  assert.ok(events.slice(1).every(event => event.reportId === report.id));
  handoff.close();
  await runtime.review(report.id, 'accepted', 'Verified');
  assert.equal(events.length, 4);
});

test('收尾等待真实回报，持久送达后未确认回报下轮不再重投', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'team-handoff-'));
  try {
    const store = new TeamStore(dir, { agentId: 'a', sessionId: 's' });
    const policy = { tools: [], skills: [], sandboxLevel: 'project' as const };
    const member = await store.create({ name: 'm', mission: 'm', rolePrompt: '', taskContext: '', constraints: '', permissions: policy }, policy);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const runtime = new TeamRuntime(store, async () => { await gate; return 'real result'; });
    const handoff = createTeamHandoff(runtime);
    await runtime.dispatch(member.id, 'task', policy, 'one');
    let ended = false;
    const pending = handoff.beforeFinish().then(messages => { ended = true; return messages; });
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(ended, false);
    release();
    assert.match((await pending)[0], /real result/);
    await runtime.wait();
    assert.deepEqual(await handoff.beforeFinish(), []);
    await handoff.inContext('main-one');
    assert.equal((await store.read()).reports[0].acknowledged, false);
    assert.deepEqual(await createTeamHandoff(runtime).notifications(), []);
    await store.acknowledge([(await store.read()).reports[0].id]);
    assert.deepEqual(await createTeamHandoff(runtime).notifications(), []);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('等待可以中止或被新输入打断，不消费回报也不停止成员', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'team-handoff-stop-'));
  const store = new TeamStore(dir, { agentId: 'a', sessionId: 's' });
  const policy = { tools: [], skills: [], sandboxLevel: 'project' as const };
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const runtime = new TeamRuntime(store, async () => { await gate; return 'late'; });
  try {
    const member = await store.create({ name: 'm', mission: 'm', rolePrompt: '', taskContext: '', constraints: '', permissions: policy }, policy);
    await runtime.dispatch(member.id, 'task', policy, 'one');
    const controller = new AbortController();
    const waiting = createTeamHandoff(runtime).beforeFinish(controller.signal);
    controller.abort();
    assert.deepEqual(await waiting, []);
    assert.equal(runtime.isActive(), true);
    assert.deepEqual(await createTeamHandoff(runtime).beforeFinish(undefined, () => true), []);
    release();
    await runtime.wait();
    assert.equal((await createTeamHandoff(runtime).notifications()).length, 1);
  } finally { release(); await runtime.wait(); await rm(dir, { recursive: true, force: true }); }
});

test('回执写入异常只通知一次，恢复后补交原回执并可再次派工', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'team-handoff-io-'));
  try {
    const store = new TeamStore(dir, { agentId: 'a', sessionId: 's' });
    const policy = { tools: [], skills: [], sandboxLevel: 'project' as const };
    const member = await store.create({ name: 'm', mission: 'm', rolePrompt: '', taskContext: '', constraints: '', permissions: policy }, policy);
    const finish = store.finish.bind(store);
    store.finish = async () => { throw new Error('fixture disk failure'); };
    let calls = 0;
    const runtime = new TeamRuntime(store, async () => { calls++; return 'side effect already happened'; });
    await runtime.dispatch(member.id, 'task', policy, 'one');
    await assert.rejects(runtime.wait(), /fixture disk failure/);
    const handoff = createTeamHandoff(runtime);
    assert.match((await handoff.beforeFinish()).join(''), /fixture disk failure/);
    assert.deepEqual(await handoff.beforeFinish(), []);
    assert.equal(calls, 1);
    assert.equal((await store.read()).reports.length, 0);
    store.finish = finish;
    await runtime.dispatch(member.id, 'task', policy, 'one');
    assert.equal(calls, 1);
    await runtime.dispatch(member.id, 'next task', policy, 'two');
    await runtime.wait();
    assert.equal(calls, 2);
    assert.deepEqual((await store.read()).reports.map(item => item.requestId), ['one', 'two']);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
