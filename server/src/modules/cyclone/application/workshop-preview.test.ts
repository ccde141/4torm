import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { CycloneWorkshopService } from './workshop-service.js';
import { addSeat, loadSeat, saveSeat } from '../../../engine/cyclone/seat-store.js';
import { createRoom, saveRoom } from '../../../engine/cyclone/room-store.js';

test('workshop overview previews human-readable saved conversation without changing its timestamps', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cyclone-preview-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const service = new CycloneWorkshopService(dir);
  const workshop = await service.create({ title: 'test' });
  const seat = await addSeat(dir, workshop.id, { agentId: 'a' });
  seat.messages = [{ role: 'assistant', content: '已找到三个来源。' }, { role: 'tool', content: '{raw:tool}' }];
  await saveSeat(dir, workshop.id, seat);
  const room = await createRoom(dir, workshop.id);
  room.publicMessages = [{ speaker: 'A', content: '核对完成。'.repeat(100), timestamp: 1 }];
  await saveRoom(dir, workshop.id, room);
  const before = await loadSeat(dir, workshop.id, seat.id);
  const summary = await service.summary(workshop.id) as { seats: Array<{ preview?: string }>; rooms: Array<{ preview?: string }> };
  assert.equal(summary.seats[0].preview, '已找到三个来源。');
  assert.ok(summary.rooms[0].preview!.length <= 201);
  assert.equal((await loadSeat(dir, workshop.id, seat.id))?.updatedAt, before?.updatedAt);
});
