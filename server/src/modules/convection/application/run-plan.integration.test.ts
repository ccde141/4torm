import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createConvectionFeature } from '../api/factory.js';
import { CollaborationRouter } from '../../../engine/collaboration/router.js';
import type { CollaborationContext } from '../../../engine/collaboration/contracts.js';
import type { PreparedConvectionFeed } from '../api/conference-feed-port.js';
import type { ConvectionRunPlan } from '../domain/run-plan.js';
import type { ConvectionConferenceEvent } from './conference-feed.js';
import { saveSession } from '../infrastructure/session-store.js';

async function fixture(t: test.TestContext) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'convection-seat-plan-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.mkdir(path.join(dir, 'agents'));
  const agents = Object.fromEntries(['chair', 'a', 'b', 'c'].map(id => [id, {
    id, name: id, model: 'demo:model', config: { tools: [], toolMode: 'selected', skills: [] },
  }]));
  await fs.writeFile(path.join(dir, 'agents', 'registry.json'), JSON.stringify(agents));
  const chairWorkspace = path.join(dir, 'agents', 'chair', '.workspace');
  await fs.mkdir(chairWorkspace, { recursive: true });
  await fs.writeFile(path.join(chairWorkspace, 'role-prompt.md'), '从成本与风险的视角分析。');
  await fs.mkdir(path.join(dir, 'tools'));
  await fs.writeFile(path.join(dir, 'tools', 'registry.json'), '[]');
  await fs.writeFile(path.join(dir, 'providers.json'), JSON.stringify({
    providers: [
      { id: 'demo', baseUrl: 'https://example.invalid/v1', models: ['model'], nativeMode: 'text' },
    ]
  }));
  const feature = createConvectionFeature({ dataDir: dir });
  const room = await feature.sessions.create({ chairAgentId: 'chair', participantAgentIds: ['a', 'b'] });
  const prompts: string[] = [];
  const fetchModel = t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    prompts.push(JSON.parse(String(init.body)).messages[0].content);
    return new Response('data: {"choices":[{"delta":{"content":"<answer>已核对</answer>"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const router = new CollaborationRouter([feature.module]);
  const human: CollaborationContext = { actor: { type: 'human', id: 'h', actingAs: 'human' }, audience: 'human',
    enabledFeatures: new Set(['convection']), permissions: new Set(['observe']), requestId: 'test' };
  const feed = await router.prepareTransport('convection', 'conferenceFeed', { sessionId: room.id }, human) as PreparedConvectionFeed;
  return { feature, room, dir, prompts, fetchModel, feed, observeRooms: () => router.prepareTransport(
    'convection', 'conferenceFeed', {}, human) as Promise<PreparedConvectionFeed>, readStatus: () => router.invoke({
    feature: 'convection', method: 'readSession', input: { sessionId: room.id } }, human) as Promise<{ runPlan?: ConvectionRunPlan }> };
}

test('点名和无新人类发言多轮执行只消费已授权席次', async t => {
  const { feature, room, prompts } = await fixture(t);
  const service = feature.discussionRounds;
  await service.start({ sessionId: room.id, round: 'public', message: '先核对', plan: { mode: 'single', speakerIds: ['b'] } });
  await service.drain();
  await service.start({ sessionId: room.id, round: 'public', plan: { mode: 'multi', rounds: 2 } });
  await service.drain();
  const saved = await feature.sessions.require(room.id);
  assert.deepEqual(saved.publicMessages.map(message => message.speaker), ['人类', 'b', 'a', 'b', 'a', 'b']);
  assert.equal(saved.runPlan, undefined);
  assert.match(prompts[0], /本场会议首次开场/);
  assert.match(prompts[0], /b（你是本轮第 1\/1 位）/);
  assert.doesNotMatch(prompts[0], /第 1\/1 轮/);
  assert.match(prompts[1], /本次连跑的第 1\/2 轮.*未重置上方历史/);
  assert.match(prompts[2], /a → b（你是本轮第 2\/2 位）/);
  assert.match(prompts[2], /点名回应.*分歧或盲区/);
  assert.match(prompts[4], /本次连跑的第 2\/2 轮.*未重置上方历史/);
  assert.match(prompts[4], /本轮是本次连跑的收口轮.*可拍板/);
});

test('已有正式发言的单轮会议承接上下文，助理以绑定角色在零工具私聊提供参谋意见', async t => {
  const { feature, room, prompts, fetchModel } = await fixture(t);
  const service = feature.discussionRounds;
  await service.start({ sessionId: room.id, round: 'public', message: '先核对',
    plan: { mode: 'single', speakerIds: ['a'] } });
  await service.drain();
  await service.start({ sessionId: room.id, round: 'public', message: '复议',
    plan: { mode: 'single', speakerIds: ['b'] } });
  await service.drain();
  await service.start({ sessionId: room.id, round: 'chair', message: '请分析取舍' });
  await service.drain();
  assert.match(prompts[1], /本会议已有前序讨论记录，这是人类新发起的一轮讨论/);
  assert.doesNotMatch(prompts[1], /首次开场|第 1\/1 轮/);
  assert.match(prompts[2], /参谋四板斧/);
  assert.match(prompts[2], /从成本与风险的视角分析。/);
  assert.match(prompts[2], /对流 · 会议助理私聊/);
  assert.doesNotMatch(prompts[2], /4torm 功能区认知|4torm 框架导航/);
  const requestBody = JSON.parse(String(fetchModel.mock.calls[2].arguments[1].body));
  assert.equal(requestBody.tools, undefined);
  assert.ok(requestBody.messages.some(({ content }: { content?: string }) => content?.startsWith('[公共会议：b]')));
});

test('停止会保留前席完成和本席过程，不发布本席已发完', { timeout: 5000 }, async t => {
  const { feature, room, fetchModel, feed } = await fixture(t);
  const service = feature.discussionRounds;
  const prepared = await service.prepare({ sessionId: room.id, round: 'public', message: '开会',
    plan: { mode: 'multi', rounds: 2 } });
  const { sessionId, runId } = prepared.receipt;
  const plans: Array<ConvectionRunPlan | null> = [];
  feed.subscribe(event => { if (event.type === 'plan-changed') plans.push(event.runPlan); });
  fetchModel.mock.mockImplementationOnce(async (_url: unknown, { signal }: RequestInit) => {
    assert.ok(signal);
    const body = new ReadableStream<Uint8Array>({ start(stream) {
      stream.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"reasoning_content":"还在核对"}}]}\n\n'));
      signal.addEventListener('abort', () => stream.error(signal.reason), { once: true });
    } });
    return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
  }, 1);

  const completed: string[] = [];
  let stop: Promise<unknown> | undefined;
  await assert.rejects(prepared.run(event => {
    if (event.type === 'agent-done') completed.push(event.agentId);
    if (event.type === 'reasoning' && event.agentId === 'b' && !stop) stop = service.abortRound({ sessionId, runId });
  }), /对流轮次已停止/);
  await stop;

  assert.deepEqual(completed, ['a']);
  assert.equal(plans.at(-1), null);
  assert.ok(plans.some(plan => plan?.steps[0].state === 'completed' && plan.steps[1].state === 'speaking'));
  assert.ok(plans.every(plan => !plan || plan.currentStepIndex <= 1));
  const saved = await feature.sessions.require(room.id);
  assert.equal(saved.runPlan, undefined);
  assert.deepEqual(saved.publicMessages.map(message => [message.speaker, message.execution?.status]),
    [['人类', undefined], ['a', undefined], ['b', 'stopped']]);
  assert.equal(saved.publicMessages.at(-1)?.reasoning, '还在核对');
  assert.equal((await feature.runs.get(sessionId, runId))?.status, 'aborted');
  assert.equal(feature.rounds.snapshot(sessionId), null);
});

test('暂停时增删改序立即重编未执行席次，保留已发表发言，助理私聊不消费席次', async t => {
  const { feature, room, feed } = await fixture(t);
  const service = feature.discussionRounds;
  const prepared = await service.prepare({ sessionId: room.id, round: 'public', message: '开会', plan: { mode: 'multi', rounds: 2 } });
  const control = { sessionId: room.id, runId: prepared.receipt.runId };
  let pending: Promise<unknown> | undefined;
  await prepared.run(event => {
    if (event.type === 'agent-start' && !pending) pending = service.pauseRound(control);
  });
  await pending;
  const paused = await feature.sessions.require(room.id);
  assert.equal(paused.runPlan?.state, 'paused');
  assert.equal(paused.runPlan?.currentStepIndex, 1);
  assert.deepEqual(paused.publicMessages.map(message => message.speaker), ['人类', 'a']);
  assert.equal(feature.rounds.snapshot(room.id), null);
  const changes: Array<ConvectionRunPlan | null> = [];
  feed.subscribe(event => { if (event.type === 'plan-changed') changes.push(event.runPlan); });
  await feature.sessions.join(room.id, 'c');
  await feature.sessions.leave(room.id, 'b');
  await feature.sessions.reorder(room.id, ['c', 'a']);
  const rebuilt = (await feature.sessions.require(room.id)).runPlan!;
  assert.deepEqual(rebuilt.steps.map(step => [step.roundIndex, step.agentId, step.state]),
    [[1, 'a', 'completed'], [1, 'c', 'waiting'], [2, 'c', 'waiting'], [2, 'a', 'waiting']]);
  assert.equal(rebuilt.currentStepIndex, 1);
  assert.equal(changes.length, 3);
  assert.deepEqual(changes.at(-1), rebuilt);
  await service.start({ sessionId: room.id, round: 'chair', message: '请总结' });
  await service.drain();
  await service.resumeRound(control);
  await service.drain();
  const ended = await feature.sessions.require(room.id);
  assert.equal(ended.runPlan, undefined);
  assert.deepEqual(ended.publicMessages.map(message => message.speaker), ['人类', 'a', 'c', 'c', 'a']);
});

test('暂停后新发言替换余下席次，过期继续指令不会触发模型', async t => {
  const { feature, room, prompts } = await fixture(t);
  const service = feature.discussionRounds;
  const prepared = await service.prepare({
    sessionId: room.id, round: 'public', message: '开会',
    plan: { mode: 'multi', rounds: 3 }
  });
  const control = { sessionId: room.id, runId: prepared.receipt.runId };
  let pending: Promise<unknown> | undefined;
  await prepared.run(event => {
    if (event.type === 'agent-start' && !pending) pending = service.pauseRound(control);
  });
  await pending;
  await service.start({ sessionId: room.id, round: 'public', message: '更换议题' });
  await service.drain();
  await assert.rejects(service.resumeRound(control));
  assert.equal(prompts.length, 3);
  assert.deepEqual((await feature.sessions.require(room.id)).publicMessages
    .map(message => message.speaker), ['人类', 'a', '人类', 'a', 'b']);
});

test('请求暂停只发布内存事实；发言期间的原子保存不会落盘 pause_pending，结束后只继续一次', async t => {
  const { feature, room, feed, readStatus, observeRooms } = await fixture(t);
  const directory = await observeRooms();
  const activity: Array<Extract<ConvectionConferenceEvent, { type: 'room-activity-changed' }>> = [];
  const unexpected: string[] = [];
  directory.subscribe(event => {
    if (event.type === 'room-activity-changed') activity.push(event);
    else if (event.type !== 'session-changed') unexpected.push(event.type);
  });
  const service = feature.discussionRounds;
  const prepared = await service.prepare({ sessionId: room.id, round: 'public', message: '开会' });
  const control = { sessionId: room.id, runId: prepared.receipt.runId };
  const states: string[] = [];
  const writes: string[] = [];
  feed.subscribe(event => { if (event.type === 'plan-changed' && event.runPlan) states.push(event.runPlan.state); });
  const rename = fs.rename.bind(fs);
  let release!: () => void, checkpoint!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const saving = new Promise<void>(resolve => { checkpoint = resolve; });
  let hold = false;
  t.mock.method(fs, 'rename', async (source: string, dest: string) => {
    if (dest.endsWith(room.id + '.json')) {
      const snapshot = JSON.parse(await fs.readFile(source, 'utf8'));
      writes.push(snapshot.runPlan?.state ?? 'none');
      if (hold) { hold = false; checkpoint(); await gate; }
    }
    return rename(source, dest);
  });
  const execution = prepared.run(event => { if (event.type === 'agent-start') hold = true; });
  try {
    await saving;
    const before = writes.length;
    // The checkpoint writer is blocked inside the atomic rename. A control call
    // that waits for another full-session write would deadlock until the gate opens.
    let timeout: NodeJS.Timeout | undefined;
    try {
      await Promise.race([service.pauseRound(control), new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error('pause waited on the checkpoint writer')), 2000);
      })]);
    } finally { clearTimeout(timeout); }
    assert.equal(writes.length, before);
    assert.equal((await feature.sessions.require(room.id)).runPlan?.state, 'running');
    assert.equal((await readStatus()).runPlan?.state, 'pause_pending');
    assert.equal((await feed.snapshot()).runPlan?.state, 'pause_pending');
    const [row] = (await directory.snapshot()).sessions;
    assert.equal(row.activeRound?.runId, control.runId);
    assert.equal(row.runPlan?.state, 'pause_pending');
    assert.equal(row.runPlan?.steps.find(step => step.state === 'speaking')?.agentId, 'a');
    assert.deepEqual(activity.at(-1), { type: 'room-activity-changed', sessionId: room.id,
      activeRound: row.activeRound, runPlan: row.runPlan });
    assert.equal(states.at(-1), 'pause_pending');
    await assert.rejects(service.resumeRound(control));
  } finally { release(); await execution; }
  assert.ok(!writes.includes('pause_pending'));
  assert.equal(writes.filter(state => state === 'paused').length, 1);
  assert.equal(activity.at(-1)?.activeRound, null);
  assert.equal(activity.at(-1)?.runPlan?.state, 'paused');
  const chair = await service.prepare({ sessionId: room.id, round: 'chair', message: '仅助理可以看到' });
  await chair.run();
  assert.ok(activity.some(event => event.activeRound?.round === 'chair' && event.runPlan?.state === 'paused'));
  assert.doesNotMatch(JSON.stringify(activity), /仅助理可以看到/);
  const results = await Promise.allSettled([service.resumeRound(control), service.resumeRound(control)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  await service.drain();
  const completed = await feature.sessions.require(room.id);
  assert.deepEqual(completed.publicMessages.map(message => message.speaker), ['人类', 'a', 'b']);
  assert.equal(completed.runPlan, undefined);
  assert.equal(activity.at(-1)?.runPlan, null);
  assert.deepEqual(unexpected, []);
});

test('暂停后清空会议发布已持久化的空计划，刷新和重启均不能继续旧席次', async t => {
  const { feature, room, feed, dir, prompts } = await fixture(t);
  const run = await feature.discussionRounds.prepare({ sessionId: room.id, round: 'public', message: '议题' });
  const control = { sessionId: room.id, runId: run.receipt.runId };
  await run.run(event => { if (event.type === 'agent-start') void feature.discussionRounds.pauseRound(control); });
  const updates: Array<ConvectionRunPlan | null> = [];
  feed.subscribe(event => { if (event.type === 'plan-changed') updates.push(event.runPlan); });
  await feature.sessions.resetContext(room.id, 'clean');
  assert.deepEqual(updates, [null]);
  assert.equal((await feed.snapshot()).runPlan, undefined);
  const restarted = createConvectionFeature({ dataDir: dir });
  const clean = await restarted.sessions.require(room.id);
  assert.equal(clean.runPlan, undefined);
  assert.deepEqual(clean.publicMessages, []);
  assert.deepEqual(clean.participantAgentIds, ['a', 'b']);
  await assert.rejects(restarted.discussionRounds.resumeRound(control));
  assert.equal(prompts.length, 1);
});

test('暂停点名保持指定人；移除唯一待发言人后收口并使旧继续命令失效', async t => {
  const { feature, room, feed } = await fixture(t);
  const prepared = await feature.discussionRounds.prepare({ sessionId: room.id, round: 'public', message: '开会',
    plan: { mode: 'single', speakerIds: ['a'] } });
  const control = { sessionId: room.id, runId: prepared.receipt.runId };
  // Before the first seat, the plan may be paused from the round-start feed.
  feed.subscribe(event => { if (event.type === 'round-start') void feature.discussionRounds.pauseRound(control); });
  await prepared.run(() => {});
  assert.equal((await feed.snapshot()).runPlan?.state, 'paused');
  await feature.sessions.join(room.id, 'c');
  await feature.sessions.reorder(room.id, ['b', 'c', 'a']);
  assert.deepEqual((await feed.snapshot()).runPlan?.steps.map(step => step.agentId), ['a']);
  await feature.sessions.leave(room.id, 'a');
  assert.equal((await feed.snapshot()).runPlan, undefined);
  await assert.rejects(feature.discussionRounds.resumeRound(control));
  assert.deepEqual((await feature.sessions.require(room.id)).publicMessages.map(message => message.speaker), ['人类']);
});

test('无效席次不创建运行记录', async t => {
  const { feature, room, prompts } = await fixture(t);
  await assert.rejects(feature.discussionRounds.start({
    sessionId: room.id, round: 'public',
    message: '发言', plan: { mode: 'single', speakerIds: ['unknown'] }
  }));
  assert.equal(feature.rounds.snapshot(room.id), null);
  assert.equal(await feature.runs.latest(room.id), null);
  assert.deepEqual(prompts, []);
});

test('暂停计划可中止，重启不复活失去执行锁的运行计划', async t => {
  const { feature, room, dir } = await fixture(t);
  const service = feature.discussionRounds;
  const prepared = await service.prepare({ sessionId: room.id, round: 'public', message: '开会' });
  const control = { sessionId: room.id, runId: prepared.receipt.runId };
  let pending: Promise<unknown> | undefined;
  await prepared.run(event => {
    if (event.type === 'agent-start' && !pending) pending = service.pauseRound(control);
  });
  await pending;
  const saved = await feature.sessions.require(room.id);
  assert.equal(saved.runPlan?.state, 'paused');
  await service.abortRound(control);
  assert.equal((await feature.sessions.require(room.id)).runPlan, undefined);
  saved.runPlan!.state = 'running';
  await saveSession(dir, saved);
  const restarted = createConvectionFeature({ dataDir: dir });
  assert.equal((await restarted.sessions.require(room.id)).runPlan, undefined);
  await assert.rejects(restarted.discussionRounds.resumeRound(control));
});
