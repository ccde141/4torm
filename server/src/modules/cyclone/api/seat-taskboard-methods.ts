import type { ModuleMethodHandler, ModuleMethodManifest } from '../../../engine/collaboration/contracts.js';
import { frameworkError } from '../../../engine/shared/framework-error.js';
import type { CycloneSeatTaskboardService, TaskboardRead, TaskboardStatusPatch,
  TaskboardUpdate } from '../application/seat-taskboard-service.js';

const id = { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$' };
const nonnegative = { type: 'integer', minimum: 0 };
const keys = ['workshopId', 'seatId'] as const;
const statuses = ['todo', 'doing', 'done', 'blocked'] as const;

export function cycloneSeatTaskboardManifests(): ModuleMethodManifest[] {
  return [{
    id: 'readCollaborationSeatTaskboard', kind: 'query', permission: 'observe', audiences: ['agent', 'internal'],
    agentTool: { name: 'read_collaboration_seat_taskboard',
      description: '读取指定工位任务板的目标、版本、任务状态及备注；使用 nextOffset 和同一 revision 续读。' },
    inputSchema: { type: 'object', additionalProperties: false, required: keys,
      properties: { workshopId: id, seatId: id, offset: nonnegative, revision: nonnegative } },
    output: { mode: 'inline' },
  }, {
    id: 'updateCollaborationSeatTaskboard', kind: 'command', permission: 'intervene', audiences: ['agent', 'internal'],
    agentTool: { name: 'update_collaboration_seat_taskboard',
      description: '携带当前任务板 expectedRevision，修改指定任务的状态或备注，保留目标及其他任务。实际落盘后返回 completed。' },
    inputSchema: { type: 'object', additionalProperties: false,
      required: [...keys, 'expectedRevision', 'updates'],
      properties: { workshopId: id, seatId: id, expectedRevision: nonnegative, updates: {
        type: 'array', minItems: 1, maxItems: 100, items: {
          type: 'object', additionalProperties: false, required: ['taskId', 'status'],
          properties: { taskId: { type: 'string', minLength: 1, maxLength: 200 },
            status: { type: 'string', enum: statuses }, note: { type: 'string', maxLength: 500 } },
        },
      } } },
    output: { mode: 'inline' },
  }];
}

export function cycloneSeatTaskboardHandlers(service: CycloneSeatTaskboardService): Record<string, ModuleMethodHandler> {
  return {
    readCollaborationSeatTaskboard: { parse: parseRead, invoke: (_context, input) => service.read(input as TaskboardRead) },
    updateCollaborationSeatTaskboard: { parse: parseUpdate, invoke: (_context, input) => service.update(input as TaskboardUpdate) },
  };
}

function parseRead(input: unknown): TaskboardRead {
  const item = exact(input, [...keys, 'offset', 'revision']);
  const offset = item.offset === undefined ? 0 : integer(item.offset);
  const revision = item.revision === undefined ? undefined : integer(item.revision);
  if (offset && revision === undefined) throw invalid();
  return { workshopId: identifier(item.workshopId), seatId: identifier(item.seatId), offset, revision };
}

function parseUpdate(input: unknown): TaskboardUpdate {
  const item = exact(input, [...keys, 'expectedRevision', 'updates']);
  if (!Array.isArray(item.updates) || !item.updates.length || item.updates.length > 100) throw invalid();
  const updates = item.updates.map(parsePatch);
  if (updates.length !== new Set(updates.map(update => update.taskId)).size) throw invalid();
  return { workshopId: identifier(item.workshopId), seatId: identifier(item.seatId),
    expectedRevision: integer(item.expectedRevision), updates };
}

function parsePatch(value: unknown): TaskboardStatusPatch {
  const { taskId, status, note } = exact(value, ['taskId', 'status', 'note']);
  if (typeof taskId !== 'string' || !taskId.trim() || taskId.length > 200
    || !statuses.some(state => state === status)
    || (note !== undefined && (typeof note !== 'string' || note.length > 500))) throw invalid();
  return { taskId, status: status as TaskboardStatusPatch['status'], note };
}

function exact(value: unknown, fields: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !fields.includes(key))) throw invalid();
  return value as Record<string, unknown>;
}

function identifier(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/.test(value)) throw invalid();
  return value;
}

function integer(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw invalid();
  return value;
}

function invalid() {
  return frameworkError({ code: 'CYCLONE_TASKBOARD_INPUT_INVALID', kind: 'validation',
    message: '工位任务板参数无效', source: 'cyclone.seat-taskboard', retryable: false });
}
