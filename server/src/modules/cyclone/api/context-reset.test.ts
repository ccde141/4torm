import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CollaborationRouter } from '../../../engine/collaboration/router.js';
import { loadRoom, saveRoom } from '../../../engine/cyclone/room-store.js';
import { loadSeat, saveSeat } from '../../../engine/cyclone/seat-store.js';
import { loadSupervisor, mutateSupervisor } from '../../../engine/cyclone/supervisor-store.js';
import type { CollaborationPermission } from '../../../engine/collaboration/contracts.js';
import { createCycloneFeature } from './factory.js';

const context = {
  actor: { type: 'human' as const, id: 'human', actingAs: 'human' as const },
  audience: 'human' as const,
  enabledFeatures: new Set(['cyclone']),
  permissions: new Set(['administer' as const]),
  requestId: 'context-reset-test',
};

test('统筹压缩等待原文归档和摘要落盘，公聊与会议助理上下文严格隔离', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-cyclone-scope-'));
  let holdSummary!: () => void;
  let startedSummary!: () => void;
  const hold = new Promise<void>(resolve => { holdSummary = resolve; });
  const started = new Promise<void>(resolve => { startedSummary = resolve; });
  const feature = createCycloneFeature({ dataDir, summarizer: { summarize: async () => {
    startedSummary();
    await hold;
    return { summary: '已存档的摘要', retainedIndexes: [] };
  } } });
  t.after(async () => { holdSummary(); await feature.shutdown(); feature.dispose();
    await fs.rm(dataDir, { recursive: true, force: true }); });
  const router = new CollaborationRouter([feature.module]);
  const workshop = await feature.workshops.create({ title: '隔离测试', chairAgentId: 'chair-a' });
  const room = await feature.rooms.create({ workshopId: workshop.id, title: '评审会' });
  const seat = await feature.workshops.addSeat({ workshopId: workshop.id, agentId: 'worker', title: '工位' });
  await mutateSupervisor(dataDir, workshop.id, state => {
    state.agentId = 'chair-a';
    state.messages = [{ role: 'user', content: '主管会话' }];
  });
  const before = (await loadRoom(dataDir, workshop.id, room.id))!;
  before.publicMessages = [{ speaker: '人类', timestamp: 1, content: '公开会话' }];
  before.chairMessages = [{ role: 'user', content: '私聊会话' }];
  before.chairActiveContext = [{ role: 'user', content: '私聊上下文' }];
  before.chairTokenUsage = { promptTokens: 100, completionTokens: 7, totalTokens: 107 };
  await saveRoom(dataDir, workshop.id, before);
  const agent = { ...context, audience: 'agent' as const,
    actor: { type: 'agent' as const, id: 'coordinator:cyclone', actingAs: 'human' as const } };
  const exec = { ...agent, permissions: new Set<CollaborationPermission>(['intervene']) };
  const control = (method: string, input: unknown, ctx = agent) => router.invoke({ feature: 'cyclone', method, input }, ctx);
  const roomInput = { workshopId: workshop.id, roomId: room.id, scope: 'public' };
  await assert.rejects(control('compactCollaborationRoom', { ...roomInput, scope: 'both' }, exec), /无效/);
  await assert.rejects(control('resetCollaborationRoom', { ...roomInput, mode: 'clear' }, exec), /没有执行此操作的权限/);
  type Receipt = { status: string; archiveId: string; remainingCount: number; archivedCount: number; summaryUpdated: boolean };
  let settled = false;
  const compaction = control('compactCollaborationRoom', roomInput, exec).finally(() => { settled = true; });
  try {
    await started;
    assert.equal(settled, false);
    await assert.rejects(control('resetCollaborationRoom', { ...roomInput, mode: 'clear' }), /正在|执行/);
    assert.equal((await loadRoom(dataDir, workshop.id, room.id))?.publicMessages[0].content, '公开会话');
  } finally { holdSummary(); }
  const completed = await compaction as Receipt;
  assert.equal(completed.status, 'completed');
  assert.equal(completed.archivedCount, 1);
  assert.equal(completed.remainingCount, 1);
  assert.equal(completed.summaryUpdated, true);
  const archive = (archiveId: string) => fs.readFile(path.join(dataDir, 'cyclone', workshop.id, 'bak', archiveId), 'utf8');
  assert.match(await archive(completed.archiveId), /公开会话/);
  assert.doesNotMatch(await archive(completed.archiveId), /私聊会话|私聊上下文/);
  const compacted = (await loadRoom(dataDir, workshop.id, room.id))!;
  assert.match(compacted.publicMessages[0].content, /已存档/);
  assert.deepEqual(compacted.chairMessages, before.chairMessages);
  assert.deepEqual(compacted.chairActiveContext, before.chairActiveContext);
  assert.deepEqual(compacted.chairTokenUsage, before.chairTokenUsage);
  const chairCompact = await control('compactCollaborationRoom', { ...roomInput, scope: 'chair' }, exec) as Receipt;
  assert.equal(chairCompact.summaryUpdated, true);
  assert.match(await archive(chairCompact.archiveId), /私聊会话|私聊上下文/);
  assert.doesNotMatch(await archive(chairCompact.archiveId), /公开会话/);
  const chairReset = await control('resetCollaborationRoom', { ...roomInput, scope: 'chair', mode: 'clear' }) as Receipt;
  assert.equal(chairReset.remainingCount, 0);
  assert.match(await archive(chairReset.archiveId), /已存档的摘要/);
  assert.doesNotMatch(await archive(chairReset.archiveId), /公开会话/);
  assert.deepEqual((await loadRoom(dataDir, workshop.id, room.id))?.publicMessages, compacted.publicMessages);
  const chief = await control('compactCollaborationSupervisor', { workshopId: workshop.id }, exec) as Receipt;
  assert.equal(chief.archivedCount, 1);
  assert.match((await loadSupervisor(dataDir, workshop.id)).messages[0].content, /已存档/);
  const supervisorReset = await control('resetCollaborationSupervisor', { workshopId: workshop.id, mode: 'clear' }) as Receipt;
  assert.equal(supervisorReset.remainingCount, 0);
  const pending = (await loadSeat(dataDir, workshop.id, seat.id))!;
  pending.messages = [{ role: 'user', content: '工位会话' }];
  await saveSeat(dataDir, workshop.id, pending);
  const seatCompact = await control('compactCollaborationSeat', { workshopId: workshop.id, seatId: seat.id }, exec) as Receipt;
  assert.equal(seatCompact.archivedCount, 1);
  assert.match(await archive(seatCompact.archiveId), /工位会话/);
  const pendingSeat = (await loadSeat(dataDir, workshop.id, seat.id))!;
  pendingSeat.pending = { native: false, question: '是否清空？' };
  await saveSeat(dataDir, workshop.id, pendingSeat);
  const seatResetInput = { workshopId: workshop.id, seatId: seat.id, mode: 'clear' };
  await assert.rejects(control('resetCollaborationSeat', seatResetInput), /挂起/);
  const seatReset = await control('resetCollaborationSeat', { ...seatResetInput, forcePending: true }) as Receipt;
  assert.match(await archive(seatReset.archiveId), /是否清空/);
  assert.equal((await loadSeat(dataDir, workshop.id, seat.id))?.pending, undefined);
});

test('中心重置只接收意图并由应用服务生成对应范围摘要', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-cyclone-reset-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const calls: Array<{ agentId: string; subject: string }> = [];
  const summarizer = { summarize: async (input: { agentId: string; subject: string }) => {
    calls.push(input);
    return { summary: `摘要:${input.subject}`, retainedIndexes: [] };
  } };
  const feature = createCycloneFeature({ dataDir, summarizer } as never);
  const router = new CollaborationRouter([feature.module]);
  const workshop = await feature.workshops.create({ title: '组', chairAgentId: 'chair-a' });
  const seat = await feature.workshops.addSeat({
    workshopId: workshop.id, agentId: 'seat-a', title: '研究员',
  });
  const room = await feature.rooms.create({ workshopId: workshop.id, title: '评审会' });
  const seatData = await loadSeat(dataDir, workshop.id, seat.id);
  assert.ok(seatData);
  seatData.messages = [{ role: 'user', content: '工位上下文' }];
  await saveSeat(dataDir, workshop.id, seatData);
  const roomData = await loadRoom(dataDir, workshop.id, room.id);
  assert.ok(roomData);
  roomData.publicMessages = [{ speaker: '人类', content: '公共上下文', timestamp: 1 }];
  roomData.chairMessages = [{ role: 'user', content: '会长上下文' }];
  await saveRoom(dataDir, workshop.id, roomData);

  await router.invoke({ feature: 'cyclone', method: 'compactSeatContext', input: {
    workshopId: workshop.id, seatId: seat.id,
  } }, context);
  await router.invoke({ feature: 'cyclone', method: 'compactRoomContext', input: {
    workshopId: workshop.id, roomId: room.id, scope: 'both',
  } }, context);

  assert.deepEqual(calls.map(call => call.agentId), ['seat-a', 'chair-a', 'chair-a']);
  assert.match((await loadSeat(dataDir, workshop.id, seat.id))?.messages[0].content ?? '', /摘要:工位/);
  const resetRoom = await loadRoom(dataDir, workshop.id, room.id);
  assert.match(resetRoom?.publicMessages[0].content ?? '', /摘要:群聊/);
  assert.match(resetRoom?.chairMessages?.[0].content ?? '', /摘要:群聊/);
  assert.equal(resetRoom?.dispatchContextVersion || 0, 0);
  assert.equal(resetRoom?.compaction?.type, 'compact-done');
  assert.equal(resetRoom?.chairCompaction?.type, 'compact-done');
  assert.equal((await loadSeat(dataDir, workshop.id, seat.id))?.compaction?.type, 'compact-done');
  await router.invoke({ feature: 'cyclone', method: 'resetRoomContext', input: {
    workshopId: workshop.id, roomId: room.id, mode: 'clear', scope: 'public',
  } }, context);
  const cleared = await loadRoom(dataDir, workshop.id, room.id);
  assert.deepEqual(cleared?.publicMessages, []);
  assert.equal(cleared?.dispatchContextVersion, 1);
  assert.match(cleared?.chairMessages?.[0].content ?? '', /摘要:群聊/);
});

test('工位、公共会议与会长摘要返回后取消均保留原文，重新加载可继续使用', async t => {
  for (const target of ['seat', 'room', 'chair'] as const) await t.test(target, async child => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-cyclone-cancel-'));
    child.after(() => fs.rm(dataDir, { recursive: true, force: true }));
    const controller = new AbortController();
    const feature = createCycloneFeature({ dataDir, summarizer: { summarize: async () => {
      controller.abort(new Error('用户停止'));
      return { summary: '不应保存的摘要', retainedIndexes: [] }; // Simulate a model transport that ignores cancellation.
    } } } as never);
    const router = new CollaborationRouter([feature.module]);
    const workshop = await feature.workshops.create({ title: '隔离测试', chairAgentId: 'chair-a' });
    const seat = await feature.workshops.addSeat({ workshopId: workshop.id, agentId: 'a', title: '工位' });
    const room = await feature.rooms.create({ workshopId: workshop.id, title: '会议' });
    const originalSeat = (await loadSeat(dataDir, workshop.id, seat.id))!;
    originalSeat.messages = [{ role: 'user', content: '原始工位内容' }];
    originalSeat.tokenUsage = { promptTokens: 9000, completionTokens: 10, totalTokens: 9010 };
    await saveSeat(dataDir, workshop.id, originalSeat);
    const originalRoom = (await loadRoom(dataDir, workshop.id, room.id))!;
    originalRoom.publicMessages = [{ speaker: '人类', content: '原始公共内容', timestamp: 1 }];
    originalRoom.chairMessages = [{ role: 'user', content: '原始会长内容' }];
    await saveRoom(dataDir, workshop.id, originalRoom);
    const method = target === 'seat' ? 'compactSeatContext' : target === 'chair' ? 'compactChairContext' : 'compactRoomContext';
    const input = target === 'seat' ? { workshopId: workshop.id, seatId: seat.id }
      : { workshopId: workshop.id, roomId: room.id, ...(target === 'room' ? { scope: 'both' } : {}) };
    await assert.rejects(router.invoke({ feature: 'cyclone', method, input },
      { ...context, signal: controller.signal }), /用户停止/);
    const fresh = createCycloneFeature({ dataDir, summarizer: { summarize: async () => ({ summary: '新摘要', retainedIndexes: [] }) } } as never);
    const savedSeat = await fresh.seats.require(workshop.id, seat.id);
    const savedRoom = await fresh.rooms.require(workshop.id, room.id);
    assert.deepEqual(savedSeat.messages, originalSeat.messages);
    assert.deepEqual(savedSeat.tokenUsage, originalSeat.tokenUsage);
    assert.deepEqual(savedRoom.publicMessages, originalRoom.publicMessages);
    assert.deepEqual(savedRoom.chairMessages, originalRoom.chairMessages);
    const progress = target === 'seat' ? savedSeat.compaction : target === 'chair' ? savedRoom.chairCompaction : savedRoom.compaction;
    assert.equal(progress?.type, 'compact-failed');
    assert.equal(progress?.aborted, true);
    // Failure releases the existing island lock; it does not wedge future compaction.
    await new CollaborationRouter([fresh.module]).invoke({ feature: 'cyclone', method, input }, context);
  });
});

test('摘要生成失败时保留原上下文且不伪装成已重置', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-cyclone-reset-fail-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const summarizer = { summarize: async () => { throw new Error('模型不可用'); } };
  const feature = createCycloneFeature({ dataDir, summarizer } as never);
  const router = new CollaborationRouter([feature.module]);
  const workshop = await feature.workshops.create({ title: '组' });
  const seat = await feature.workshops.addSeat({
    workshopId: workshop.id, agentId: 'seat-a', title: '研究员',
  });
  const seatData = await loadSeat(dataDir, workshop.id, seat.id);
  assert.ok(seatData);
  seatData.messages = [{ role: 'user', content: '不能丢失' }];
  await saveSeat(dataDir, workshop.id, seatData);

  await assert.rejects(() => router.invoke({
    feature: 'cyclone', method: 'resetSeatContext', input: {
      workshopId: workshop.id, seatId: seat.id, mode: 'summary',
    },
  }, context), /模型不可用/);
  assert.equal((await loadSeat(dataDir, workshop.id, seat.id))?.messages[0].content, '不能丢失');
  const archives = await fs.readdir(path.join(dataDir, 'cyclone', workshop.id, 'bak'));
  assert.equal(archives.length, 1);
  const archive = JSON.parse(await fs.readFile(path.join(dataDir, 'cyclone', workshop.id, 'bak', archives[0]), 'utf8'));
  assert.equal(archive.messages[0].content, '不能丢失');
});
