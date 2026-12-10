import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createWorkshop } from './workshop-store.js';
import { addSeat, loadSeat, saveSeat } from './seat-store.js';

test('工位持久化保留消息接收时间，旧记录仍然无时间', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cyclone-message-time-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const workshop = await createWorkshop(dataDir, { title: '时间验证' });
  const seat = await addSeat(dataDir, workshop.id, { agentId: 'fixture', title: '工位' });
  const timestamp = '2026-12-02T01:00:00.000Z';
  seat.messages.push({ role: 'user', content: '旧记录' }, { role: 'user', content: '新记录', timestamp });
  await saveSeat(dataDir, workshop.id, seat);
  const restored = await loadSeat(dataDir, workshop.id, seat.id);
  assert.deepEqual(restored?.messages, seat.messages);
});
