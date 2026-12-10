import { listWorkshopDispatches, loadDispatch, mutateDispatch, updateDispatch, type CycloneDispatch } from './dispatch-store.js';
import { isDispatchVisibleInRoom } from './dispatch-visibility.js';
import { loadRoom, saveRoom, tryAcquireRoomLock } from './room-store.js';

async function requireRoomDispatch(
  dataDir: string,
  workshopId: string,
  roomId: string,
  dispatchId: string,
  action?: 'include',
): Promise<CycloneDispatch> {
  const [item, room] = await Promise.all([
    loadDispatch(dataDir, workshopId, dispatchId),
    loadRoom(dataDir, workshopId, roomId),
  ]);
  if (!item || !room) throw new Error('派发不存在');
  if (action === 'include' && item.sourceKind === 'seat') {
    throw new Error('工位私聊发起的派发不能带入群聊');
  }
  if (action === 'include' && !item.sourceRoomId) {
    throw new Error('该派发没有来源群聊，不能带入讨论');
  }
  if (item.sourceRoomId !== roomId || !isDispatchVisibleInRoom(item, room)) {
    throw new Error('派发不存在');
  }
  return item;
}

async function saveDecision(
  dataDir: string,
  item: CycloneDispatch,
  patch: Partial<CycloneDispatch>,
): Promise<CycloneDispatch> {
  const updated = await updateDispatch(dataDir, item.workshopId, item.id, patch);
  if (!updated) throw new Error('派发不存在');
  return updated;
}

export async function markDispatchRead(
  dataDir: string, workshopId: string, roomId: string, dispatchId: string,
): Promise<CycloneDispatch> {
  const item = await requireRoomDispatch(dataDir, workshopId, roomId, dispatchId);
  if (item.readState === 'read') return item;
  return saveDecision(dataDir, item, { readState: 'read' });
}

export async function markSeatDispatchesRead(
  dataDir: string, workshopId: string, seatId: string,
): Promise<CycloneDispatch[]> {
  const unreadResults = (await listWorkshopDispatches(dataDir, workshopId)).filter(item => (
    item.targetSeatId === seatId
    && item.readState === 'unread'
    && (item.status === 'completed' || item.status === 'failed')
  ));
  return Promise.all(unreadResults.map(item => saveDecision(dataDir, item, { readState: 'read' })));
}

export async function dismissDispatch(
  dataDir: string, workshopId: string, roomId: string, dispatchId: string,
): Promise<CycloneDispatch> {
  await requireRoomDispatch(dataDir, workshopId, roomId, dispatchId);
  const updated = await mutateDispatch(dataDir, workshopId, dispatchId, item => {
    if (item.decisionState === 'dismissed') return null;
    if (item.decisionState !== 'pending') throw new Error('该派发已经完成决策，不能忽略');
    return { ...item, decisionState: 'dismissed', readState: 'read' };
  });
  if (!updated) throw new Error('派发不存在');
  return updated;
}

function assertIncludeable(item: CycloneDispatch): void {
  if (item.decisionState === 'dismissed') throw new Error('已忽略的派发不能带入讨论');
  if (item.decisionState === 'expired') throw new Error('已过期的派发不能带入讨论');
  if (item.decisionState !== 'pending') throw new Error('该派发已经完成决策');
  if (item.status !== 'completed') throw new Error('派发尚未完成，不能带入讨论');
}

export async function includeDispatchResult(
  dataDir: string, workshopId: string, roomId: string, dispatchId: string,
): Promise<CycloneDispatch> {
  const release = tryAcquireRoomLock(workshopId, roomId);
  if (!release) throw new Error('群聊正在运行，请在本轮结束后重试');
  try {
    await requireRoomDispatch(dataDir, workshopId, roomId, dispatchId, 'include');
    const updated = await mutateDispatch(dataDir, workshopId, dispatchId, async item => {
      if (item.decisionState === 'included') return null;
      assertIncludeable(item);
      const room = await loadRoom(dataDir, workshopId, roomId);
      if (!room) throw new Error('群聊不存在');
      const messageId = `dispatch-result-${item.id}`;
      if (!room.publicMessages.some(message => message.id === messageId)) {
        room.publicMessages.push({
          id: messageId, speaker: '系统',
          content: `异步工位「${item.targetSeatTitle}」已完成任务「${item.task}」：\n\n${item.response || ''}`,
          timestamp: Date.now(), kind: 'dispatch-result', dispatchId: item.id,
        });
        await saveRoom(dataDir, workshopId, room);
      }
      return { ...item, decisionState: 'included', readState: 'read', includedMessageId: messageId };
    });
    if (!updated) throw new Error('派发不存在');
    return updated;
  } finally {
    release();
  }
}
