import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const page = fs.readFileSync('src/cyclone/ui/pages/CyclonePage.tsx', 'utf8');
const sidebar = fs.readFileSync('src/cyclone/ui/pages/CycloneSidebar.tsx', 'utf8');
const workspaceStatus = fs.readFileSync('src/cyclone/ui/pages/cyclone-workspace-status.ts', 'utf8');
const seatRunners = fs.readFileSync('src/cyclone/ui/pages/useSeatStreamRunners.ts', 'utf8');

test('气旋群聊列表提供带确认的删除入口', () => {
  assert.match(page, /async function deleteRoom\(roomId: string, title: string\)/);
  assert.match(page, /cyclone\.shell\.deleteRoomTitle/);
  assert.match(sidebar, /title=\{t\('cyclone\.shell\.deleteRoom'\)\}/);
});

test('服务端确认删除后才清理双会话草稿、运行态与对应标签', () => {
  const handler = page.slice(page.indexOf('async function deleteRoom('), page.indexOf('async function createRoom('));
  const request = handler.indexOf('deleteCycloneRoom(workshopId, roomId)');
  assert.ok(request >= 0);
  const success = handler.indexOf(')) return;', request);
  assert.ok(success > request);
  assert.ok(handler.indexOf('drafts.discard(workshopId, `room:${roomId}`)') > success);
  assert.ok(handler.indexOf('drafts.discard(workshopId, `chair:${roomId}`)') > success);
  assert.ok(handler.indexOf('roomRunners.kill', request) > request);
  assert.ok(handler.indexOf('seatRunners.kill', request) > request);
  assert.match(handler, /chairStreamKey\(roomId\)/);
  assert.match(handler, /closeWorkspaceView\(tab\)/);
});

test('工作室与工位拒绝删除时不清理本地运行、队列或草稿', () => {
  for (const [start, end] of [['deleteWorkshop', 'createSeat'], ['deleteSeat', 'deleteRoom']]) {
    const handler = page.slice(page.indexOf(`async function ${start}(`), page.indexOf(`async function ${end}(`));
    const success = handler.indexOf(')) return;', handler.indexOf('if (!await runControl('));
    assert.ok(success >= 0);
    assert.ok(handler.indexOf('drafts.') > success);
    assert.ok(handler.indexOf('seatRunners.kill(') > success);
    assert.match(handler, /activeWidRef\.current === workshopId/);
  }
});

test('运行中的公共会话、会议助理私聊或异步派发禁止触发删除', () => {
  assert.match(workspaceStatus, /getRoomRunner\(room\.id\)\?\.streaming/);
  assert.match(workspaceStatus, /getSeatRunner\(input\.chairKey\(room\.id\)\)\?\.streaming/);
  assert.match(workspaceStatus, /'awaiting_human'/);
  assert.match(sidebar, /disabled=\{running\}/);
});

test('删除会议助理会话时即使没有 runner 也会清理队列', () => {
  const start = seatRunners.indexOf('const kill = useCallback');
  const block = seatRunners.slice(start, seatRunners.indexOf('/** SeatChat reload', start));
  const earlyReturn = block.indexOf('if (!r) return');
  const clearQueue = block.indexOf('queues.current.delete(seatId)');
  assert.ok(clearQueue >= 0 && clearQueue < earlyReturn);
});
