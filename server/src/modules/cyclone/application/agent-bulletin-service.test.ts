import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { applyBulletinOps, readBulletinHistory, subscribeBulletinChanges } from '../../../engine/cyclone/bulletin.js';
import { CycloneWorkshopService } from './workshop-service.js';
import { CycloneAgentBulletinService } from './agent-bulletin-service.js';

test('Agent 公告由可信执行身份署名，读取可分页且变更后旧游标失效', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cyclone-agent-bulletin-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const workshops = new CycloneWorkshopService(dataDir);
  const workshop = await workshops.create({ title: '工程组' });
  const service = new CycloneAgentBulletinService(dataDir, workshops);
  await service.post(workshop.id, '第一条', 'agent-a');
  await service.post(workshop.id, '第二条', 'agent-a');
  const first = await service.read(workshop.id, 1);
  assert.equal(first.items.length, 1);
  assert.equal(first.items[0]?.author, 'Agent:agent-a');
  assert.ok(first.nextCursor);
  const second = await service.read(workshop.id, 1, first.nextCursor);
  assert.equal(second.items[0]?.text, '第二条');
  assert.equal((await readBulletinHistory(dataDir, workshop.id)).length, 2);
  await service.post(workshop.id, '第三条', 'agent-b');
  await assert.rejects(service.read(workshop.id, 1, first.nextCursor),
    hasCode('CYCLONE_BULLETIN_CHANGED'));
});

test('外部统筹的公告批量修改原子落盘，撤回不会覆盖更新的决定', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cyclone-agent-bulletin-lifecycle-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const workshops = new CycloneWorkshopService(dataDir);
  const workshop = await workshops.create({});
  const service = new CycloneAgentBulletinService(dataDir, workshops);
  const notifications: string[] = [];
  t.after(subscribeBulletinChanges(dataDir, changed => notifications.push(changed)));
  const first = await service.update(workshop.id, [{ op: 'add', text: '第一版' }], 'agent-a', 'agent');
  const id = first.changes[0].entryId;
  await assert.rejects(service.update(workshop.id,
    [{ op: 'update', id, text: '无法落盘的批次' }, { op: 'remove', id: 'missing' }], 'agent-a', 'agent'),
    hasCode('CYCLONE_BULLETIN_ENTRY_NOT_FOUND'));
  assert.equal((await service.read(workshop.id)).items[0].text, '第一版');
  await service.update(workshop.id, [{ op: 'update', id, text: '第二版' }], 'agent-b', 'agent');
  await assert.rejects(service.revert(workshop.id, first.changes[0].sequence, 'agent-a', 'agent'),
    hasCode('CYCLONE_BULLETIN_ENTRY_CONFLICT'));
  await service.update(workshop.id, [{ op: 'remove', id }], 'agent-b', 'agent');
  const restored = await service.update(workshop.id, [{ op: 'restore', id, text: '第二版' }], 'agent-a', 'agent');
  assert.equal((await service.read(workshop.id)).items[0].text, '第二版');
  const reverted = await service.revert(workshop.id, restored.changes[0].sequence, 'agent-c', 'agent');
  assert.equal(reverted.changes[0].revertOf, restored.changes[0].sequence);
  const history = (await service.history(workshop.id)).items;
  assert.deepEqual(history.map(item => item.kind), ['revert', 'restore', 'remove', 'update', 'add']);
  assert.equal(history[0].actor, 'Agent:agent-c');
  assert.equal((await service.read(workshop.id)).total, 0);
  assert.deepEqual(notifications, Array(5).fill(workshop.id));
  await assert.rejects(service.revert(workshop.id, restored.changes[0].sequence,
    'agent-c', 'agent', reverted.changes[0].sequence), hasCode('CYCLONE_BULLETIN_ENTRY_NOT_FOUND'));
  await service.revert(workshop.id, reverted.changes[0].sequence, 'agent-c', 'agent');
  const second = history.find(item => item.kind === 'update')!;
  const latest = (await service.history(workshop.id)).items[0];
  await service.revert(workshop.id, second.seq, 'agent-c', 'agent', latest.seq);
  assert.equal((await service.read(workshop.id)).items[0].text, '第一版');
});

test('公告板满额时 Agent 追加明确失败，不伪报成功', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cyclone-agent-bulletin-full-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const workshops = new CycloneWorkshopService(dataDir);
  const workshop = await workshops.create({ title: '满额组' });
  await applyBulletinOps(dataDir, workshop.id,
    Array.from({ length: 60 }, (_, i) => ({ op: 'add' as const, text: `条目 ${i}` })), '人类');
  const service = new CycloneAgentBulletinService(dataDir, workshops);
  await assert.rejects(service.post(workshop.id, '第 61 条', 'agent-a'),
    hasCode('CYCLONE_BULLETIN_FULL'));
  assert.equal((await service.read(workshop.id, 60)).items.length, 60);
});

function hasCode(code: string) {
  return (error: unknown) => (error as { data?: { code?: string } }).data?.code === code;
}
