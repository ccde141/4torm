import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CollaborationRouter } from '../../../engine/collaboration/router.js';
import type { CollaborationContext } from '../../../engine/collaboration/contracts.js';
import { addSeat, tryAcquireSeatLock } from '../../../engine/cyclone/seat-store.js';
import { seatTaskboardFile } from '../../../engine/cyclone/paths.js';
import { execTaskBoard, readTaskboard } from '../../../engine/shared/taskboard.js';
import { createCycloneFeature } from './factory.js';

const observe: CollaborationContext = {
  actor: { type: 'agent', id: 'coordinator:cyclone', actingAs: 'human' }, audience: 'agent',
  enabledFeatures: new Set(['cyclone']), permissions: new Set(['observe']), requestId: 'delegation-test',
};

test('气旋工位任务板工具共享前端落盘、按版本更新状态，并发送工作室范围通知', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-cyclone-board-'));
  const feature = createCycloneFeature({ dataDir });
  t.after(async () => {
    await feature.shutdown();
    feature.dispose();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const router = new CollaborationRouter([feature.module]);
  const watch = { ...observe, permissions: new Set(['observe', 'intervene'] as const) };
  const workshop = await feature.workshops.create({ title: '执行组' });
  const other = await feature.workshops.create({ title: '隔离组' });
  const seat = await addSeat(dataDir, workshop.id, { agentId: 'fixture-agent', title: '核验工位' });
  const scope = { workshopId: workshop.id, seatId: seat.id };
  const file = seatTaskboardFile(dataDir, workshop.id, seat.id);
  const notify: unknown[] = [];
  t.after(feature.changes.subscribe(event => {
    if (event.scope === 'taskboard') notify.push({ workshopId: event.workshopId, seatId: event.id });
  }));

  const configure = (input: unknown, context: CollaborationContext = watch) => router.invoke({
    feature: 'cyclone', method: 'updateCollaborationSeatTaskboard', input,
  }, context);
  const read = (input: unknown) => router.invoke({
    feature: 'cyclone', method: 'readCollaborationSeatTaskboard', input,
  }, observe) as Promise<{ revision: number; nextOffset?: number; items: Array<{ id: string; status: string }> }>;
  const tasks = Array.from({ length: 8 }, (_, i) => ({ id: `task-${i}`, title: `核对 ${i}`, status: 'todo' }));
  assert.equal((await execTaskBoard(file, { action: 'set', expectedRevision: 0, goal: '核对交接', tasks })).ok, true);
  assert.equal((await read(scope)).nextOffset, 5);
  assert.equal((await read({ ...scope, offset: 5, revision: 1 })).items[0].id, 'task-5');

  const update = { ...scope, expectedRevision: 1, updates: [{ taskId: 'task-1', status: 'done', note: '已核实' }] };
  await assert.rejects(configure(update, observe), /权限/);
  await assert.rejects(configure({ ...update, workshopId: other.id }), /工位不存在/);
  const release = tryAcquireSeatLock(workshop.id, seat.id);
  assert.ok(release);
  try { await assert.rejects(configure(update), /工位正在处理/); } finally { release(); }
  await assert.rejects(configure({ ...update, updates: [{ taskId: 'other-task', status: 'done' }] }), /任务不存在/);
  assert.deepEqual(await configure(update), { ...scope, status: 'completed', revision: 2, updatedTaskIds: ['task-1'] });
  assert.deepEqual(notify, [scope]);
  assert.equal(readTaskboard(file)?.goal, '核对交接');
  assert.deepEqual(readTaskboard(file)?.tasks[1], { ...tasks[1], status: 'done', note: '已核实' });
  assert.deepEqual(readTaskboard(file)?.tasks[2], tasks[2]);
  await assert.rejects(configure(update), /当前版本 2/);
  await assert.rejects(read({ ...scope, offset: 5, revision: 1 }), /当前版本 2/);
});
