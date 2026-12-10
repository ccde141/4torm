import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDispatch, updateDispatch } from '../../../engine/cyclone/dispatch-store.js';
import { createWorkshop } from '../../../engine/cyclone/workshop-store.js';
import { createCycloneOperationLookup, createCycloneRuntimeSource } from './operation-adapter.js';
import { beginSeatContact } from '../../../engine/cyclone/seat-event-journal.js';
import { mutateSupervisor } from '../../../engine/cyclone/supervisor-store.js';
import { addSeat, saveSeat } from '../../../engine/cyclone/seat-store.js';
import type { CycloneRunSnapshot } from '../domain/operation-snapshot.js';
import { pendingInputFingerprint } from '../domain/pending-input.js';
import { CycloneRunRepository } from '../infrastructure/run-repository.js';

test('派发实体不伪装成可精确查询的执行轮次', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-cyclone-probe-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const workshop = await createWorkshop(dataDir, { title: '工作室' });
  const dispatch = await createDispatch(dataDir, {
    workshopId: workshop.id, sourceRoomId: 'room-a', sourceSeatId: 'seat-a',
    sourceSeatTitle: '架构', sourceTurnId: 'turn-a', sourceRoundSeq: 1,
    dispatchOrder: 0, targetSeatId: 'seat-b', targetSeatTitle: '实现', task: '检查接口',
  });
  const source = createCycloneRuntimeSource(dataDir, {
    list: () => [], signal: () => new AbortController().signal,
  });
  const active = (await source.snapshots()).find(item => item.operationId === `dispatch:${dispatch.id}`);
  assert.equal(active?.status, 'queued');
  assert.equal(active?.runId, undefined);
  await updateDispatch(dataDir, workshop.id, dispatch.id, { status: 'completed' });
  const settled = (await source.snapshots()).find(item => item.operationId === `dispatch:${dispatch.id}`);
  assert.equal(settled?.status, 'completed');
  assert.equal(settled?.runId, undefined);
});

test('内部工位联络复用工位探针身份，结束后不残留运行态', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-cyclone-contact-probe-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const workshop = await createWorkshop(dataDir, { title: '联络工作室' });
  const source = createCycloneRuntimeSource(dataDir, {
    list: () => [], signal: () => new AbortController().signal,
  });
  const lease = await beginSeatContact(dataDir, { workshopId: workshop.id,
    seatId: 'seat-b', agentId: 'agent-a', sourceSeatId: 'seat-a',
    sourceTitle: '统筹', title: '检查验收条件' });
  const identity = `seat:${workshop.id}:seat-b`;
  const active = await source.snapshots();
  assert.equal(active.find(item => item.operationId === identity)?.status, 'running');
  assert.equal(active.find(item => item.operationId === identity)?.phase, 'seat-contact');
  assert.equal(active.find(item => item.operationId === identity)?.runId, undefined);
  assert.equal(active.find(item => item.operationId === workshop.id)?.status, 'running');
  await lease.finish('completed');
  const done = await source.snapshots();
  assert.equal(done.find(item => item.operationId === identity)?.status, 'completed');
  assert.equal(done.find(item => item.operationId === workshop.id)?.status, 'idle');
});

test('主管 Ask 只将当前挂起轮次投影为等待，不污染旧轮次或失败事实', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cyclone-supervisor-probe-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const workshop = await createWorkshop(dataDir, { title: '主管工作室' });
  await mutateSupervisor(dataDir, workshop.id, current => {
    current.pending = { question: '采用哪个方案？', native: true, pendingToolCallId: 'ask-current' };
  });
  const current: CycloneRunSnapshot = { workshopId: workshop.id,
    operationId: `supervisor:${workshop.id}:supervisor`, targetKind: 'supervisor', targetId: 'supervisor',
    phase: 'supervisor-chat', runId: 'current', status: 'completed',
    startedAt: '2026-10-20T01:00:00.000Z', updatedAt: '2026-10-20T01:00:01.000Z' };
  const old = { ...current, runId: 'old', startedAt: '2026-10-19T01:00:00.000Z' };
  let records = [old];
  const source = createCycloneRuntimeSource(dataDir,
    { list: () => [], signal: () => new AbortController().signal },
    { list: async () => records, latest: async () => current });
  assert.equal((await source.snapshots()).find(item => item.runId === 'old')?.status, 'completed');
  records = [current];
  const snapshots = await source.snapshots();
  assert.equal(snapshots.find(item => item.runId === 'current')?.status, 'waiting');
  assert.equal(snapshots.find(item => item.runId === 'current')?.waitingReason, '等待人类回答');
  current.status = 'failed'; current.error = '执行失败';
  const failed = (await source.snapshots()).find(item => item.runId === 'current');
  assert.equal(failed?.status, 'failed');
  assert.equal(failed?.waitingReason, undefined);
  current.status = 'completed';
  await mutateSupervisor(dataDir, workshop.id, supervisor => { supervisor.pending = undefined; });
  assert.equal((await source.snapshots()).find(item => item.runId === 'current')?.status, 'completed');
});

test('精确运行按已持久接续链恢复，并识别未接续的旧问题', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cyclone-run-continuation-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const workshop = await createWorkshop(dataDir, { title: '主管工作室' });
  const operationId = `supervisor:${workshop.id}:supervisor`;
  const first = { workshopId: workshop.id, operationId, targetKind: 'supervisor', targetId: 'supervisor',
    phase: 'supervisor-chat', runId: 'first', startedAt: '2026-11-20T01:00:00.000Z' } as const;
  const pending = { question: '采用哪个方案？', native: true };
  const firstMessages = [{ role: 'user', content: '制定计划' }] as const;
  const fingerprint = pendingInputFingerprint({ pending, messages: firstMessages });
  await mutateSupervisor(dataDir, workshop.id, current => {
    current.pending = pending;
    current.messages = [...firstMessages];
  });
  const runs = new CycloneRunRepository(dataDir);
  await runs.start(first);
  await runs.finish(operationId, first.runId, 'completed', undefined, undefined, fingerprint);
  const lookup = (repo: CycloneRunRepository) => createCycloneOperationLookup(dataDir,
    { list: () => [], signal: () => new AbortController().signal }, repo);
  const identity = { operationId, runId: first.runId };
  assert.equal((await lookup(runs).inspect(identity))?.status, 'waiting');

  const invalidResume = { ...first, phase: 'supervisor-resume', runId: 'unrelated',
    startedAt: '2026-11-20T01:01:00.000Z' } as const;
  await mutateSupervisor(dataDir, workshop.id, current => {
    current.messages.push({ role: 'user', content: '另一次任务' });
  });
  const unrelated = await runs.start(invalidResume, pendingInputFingerprint({ pending,
    messages: [...firstMessages, { role: 'user', content: '另一次任务' }] }));
  assert.equal(unrelated.continuesRunId, undefined);
  assert.equal((await lookup(runs).inspect(identity))?.errorCode, 'CYCLONE_PENDING_INPUT_CLOSED');
  await runs.finish(operationId, unrelated.runId, 'completed');

  const next = { ...first, runId: 'next', startedAt: '2026-11-20T01:02:00.000Z' };
  await runs.start(next);
  await mutateSupervisor(dataDir, workshop.id, current => { current.messages = [...firstMessages]; });
  await runs.finish(operationId, next.runId, 'completed', undefined, undefined, fingerprint);
  const resumed = await runs.start({ ...invalidResume, runId: 'resumed', startedAt: '2026-11-20T01:03:00.000Z' }, fingerprint);
  assert.equal(resumed.continuesRunId, next.runId);
  await mutateSupervisor(dataDir, workshop.id, current => { current.pending = undefined; });
  await runs.finish(operationId, resumed.runId, 'completed');
  const reloaded = new CycloneRunRepository(dataDir);
  const fact = await lookup(reloaded).inspect({ operationId, runId: next.runId });
  assert.equal(fact?.status, 'completed');
  assert.equal(fact?.runId, next.runId);
  assert.match(fact?.resultSummary ?? '', /resumed/);
});

test('工位的挂起问答在总览与精确查询使用同一个运行状态', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cyclone-seat-waiting-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const workshop = await createWorkshop(dataDir, { title: '工位工作室' });
  const seat = await addSeat(dataDir, workshop.id, { agentId: 'agent-a' });
  seat.pending = { question: '确认交付范围？', native: true };
  await saveSeat(dataDir, workshop.id, seat);

  const identity = { operationId: `seat:${workshop.id}:${seat.id}`, runId: 'seat-ask' };
  const runs = new CycloneRunRepository(dataDir);
  await runs.start({ ...identity, workshopId: workshop.id, targetKind: 'seat', targetId: seat.id,
    phase: 'seat-chat', startedAt: '2026-11-20T01:00:00.000Z' });
  await runs.finish(identity.operationId, identity.runId, 'completed',
    undefined, undefined, pendingInputFingerprint(seat));
  const executions = { list: () => [], signal: () => new AbortController().signal };
  const source = createCycloneRuntimeSource(dataDir, executions, runs);
  const lookup = createCycloneOperationLookup(dataDir, executions, runs);
  const snapshot = async () => (await source.snapshots()).find(item => item.runId === identity.runId);
  assert.equal((await lookup.inspect(identity))?.status, 'waiting');
  assert.equal((await snapshot())?.status, 'waiting');

  seat.messages.push({ role: 'user', content: '新一轮上下文' });
  await saveSeat(dataDir, workshop.id, seat);
  assert.equal((await lookup.inspect(identity))?.errorCode, 'CYCLONE_PENDING_INPUT_CLOSED');
  assert.equal((await snapshot())?.errorCode, 'CYCLONE_PENDING_INPUT_CLOSED');
});
