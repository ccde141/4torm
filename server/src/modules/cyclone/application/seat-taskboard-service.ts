import { frameworkError } from '../../../engine/shared/framework-error.js';
import { execTaskBoard, readTaskboard, type TaskStatus } from '../../../engine/shared/taskboard.js';
import { seatTaskboardFile } from '../../../engine/cyclone/paths.js';
import { tryAcquireSeatLock } from '../../../engine/cyclone/seat-store.js';
import type { CycloneChangeFeed } from './change-feed.js';
import type { CycloneSeatService } from './seat-service.js';

export interface TaskboardStatusPatch { taskId: string; status: TaskStatus; note?: string }
export interface TaskboardScope { workshopId: string; seatId: string }
export interface TaskboardRead extends TaskboardScope { offset?: number; revision?: number }
export interface TaskboardUpdate extends TaskboardScope {
  expectedRevision: number;
  updates: TaskboardStatusPatch[];
}

export class CycloneSeatTaskboardService {
  constructor(private readonly dataDir: string, private readonly seats: CycloneSeatService,
    private readonly changes: CycloneChangeFeed) {}

  async read({ workshopId, seatId, offset = 0, revision }: TaskboardRead) {
    await this.seats.require(workshopId, seatId);
    const board = readTaskboard(seatTaskboardFile(this.dataDir, workshopId, seatId));
    const current = board?.revision ?? 0;
    if (revision !== undefined && revision !== current) throw versionConflict(current);
    const tasks = board?.tasks ?? [];
    if (offset > tasks.length) throw boardError('CYCLONE_TASKBOARD_OFFSET_INVALID', 'validation', '任务板分页位置无效');
    const items = tasks.slice(offset, offset + 5);
    const next = offset + items.length;
    return { workshopId, seatId, revision: current, goal: board?.goal ?? '', total: tasks.length, items,
      ...(next < tasks.length ? { nextOffset: next } : {}) };
  }

  async update({ workshopId, seatId, expectedRevision, updates }: TaskboardUpdate) {
    // Retiring the seat or deleting the workshop takes this same lock.
    const release = tryAcquireSeatLock(workshopId, seatId);
    if (!release) throw boardError('CYCLONE_SEAT_BUSY', 'conflict', '工位正在处理中，请在当前操作结束后更新任务板');
    try {
      await this.seats.require(workshopId, seatId);
      const file = seatTaskboardFile(this.dataDir, workshopId, seatId);
      const board = readTaskboard(file);
      if ((board?.revision ?? 0) !== expectedRevision) throw versionConflict(board?.revision ?? 0);
      if (!board) throw boardError('CYCLONE_TASKBOARD_NOT_FOUND', 'not_found', '工位还没有任务板');
      const existingIds = new Set(board.tasks.map(task => task.id));
      if (updates.some(update => !existingIds.has(update.taskId))) throw boardError(
        'CYCLONE_TASKBOARD_TASK_NOT_FOUND', 'not_found', '指定任务不存在，请重新读取任务板');
      const edits = new Map(updates.map(update => [update.taskId, update]));
      const tasks = board.tasks.map(task => {
        const edit = edits.get(task.id);
        return edit ? { ...task, status: edit.status, ...(edit.note === undefined ? {} : { note: edit.note }) } : task;
      });
      // The final revision check and write share the browser and seat runner's atomic taskboard queue.
      const result = await execTaskBoard(file, { action: 'set', expectedRevision, goal: board.goal, tasks });
      if (result.conflict) throw versionConflict(result.meta?.taskboard?.revision ?? 0);
      if (!result.ok || !result.meta?.taskboard) throw boardError(
        result.errorCode ?? 'CYCLONE_TASKBOARD_WRITE_FAILED', 'io', result.result);
      this.changes.publish(workshopId, 'taskboard', seatId);
      return { status: 'completed' as const, workshopId, seatId, revision: result.meta.taskboard.revision,
        updatedTaskIds: updates.map(update => update.taskId) };
    } finally {
      release();
    }
  }
}

function versionConflict(revision: number) {
  return boardError('CYCLONE_TASKBOARD_VERSION_CONFLICT', 'conflict', `任务板已变化（当前版本 ${revision}），请刷新后重试`);
}

function boardError(code: string, kind: 'io' | 'validation' | 'conflict' | 'not_found', message: string) {
  return frameworkError({ code, kind, message, source: 'cyclone.seat-taskboard', retryable: false });
}
