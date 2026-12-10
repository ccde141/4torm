import assert from 'node:assert/strict';
import test from 'node:test';
import { cycloneCollaborationHandlers } from './collaboration-methods.js';

test('协作轮次解析接受 Schema 允许的 2 万字符消息并拒绝超限', () => {
  const handler = cycloneCollaborationHandlers({} as never, {} as never).startCollaborationRound;
  assert.ok(handler);
  const base = { workshopId: 'cyc-1', roomId: 'room-1' };
  assert.equal((handler.parse({ ...base, message: '字'.repeat(20_000) }) as {
    message: string;
  }).message.length, 20_000);
  assert.throws(() => handler.parse({ ...base, message: '字'.repeat(20_001) }));
});

test('Agent 可独立或随协作轮次指定前端的三种入会发言方式，拒绝重复席次', () => {
  const handlers = cycloneCollaborationHandlers({} as never, {} as never);
  const input = { workshopId: 'cyc-1', roomId: 'room-1', intros: [
    { seatId: 'seat-a', behavior: 'summary' },
    { seatId: 'seat-b', behavior: 'intro' },
    { seatId: 'seat-c', behavior: 'none' },
  ] };
  assert.deepEqual(handlers.startCollaborationRoomIntroduction.parse(input), input);
  assert.deepEqual(handlers.startCollaborationRound.parse({ ...input, message: '开始交流' }), { ...input, message: '开始交流' });
  assert.throws(() => handlers.startCollaborationRoomIntroduction.parse({
    ...input, intros: [input.intros[0], input.intros[0]],
  }));
  assert.throws(() => handlers.startCollaborationRoomIntroduction.parse({
    ...input, intros: [{ seatId: 'seat-a', behavior: 'unsupported' }],
  }));
});
