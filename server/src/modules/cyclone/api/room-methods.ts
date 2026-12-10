import type { ModuleMethodHandler, ModuleMethodManifest } from '../../../engine/collaboration/contracts.js';
import { frameworkError } from '../../../engine/shared/framework-error.js';
import type {
  CycloneRoomService, CreateRoomInput, ExpectedRoomMessage,
} from '../application/room-service.js';
import { commandId, commandLabel, completedAgentCommand, withAgentCommand } from './agent-command-manifest.js';

const audiences: ModuleMethodManifest['audiences'] = ['human', 'internal'];
const roomIdentity = { workshopId: commandId, roomId: commandId };
const roomKeys = ['workshopId', 'roomId'];

export function cycloneRoomManifests(): ModuleMethodManifest[] {
  return [
    method('createRoom', 'design'), method('joinRoom', 'design'),
    method('leaveRoom', 'design'),
    withAgentCommand(method('setRoomParticipants', 'design'), 'set_collaboration_room_members',
      '按提交的完整名单设置群聊成员和发言顺序。运行中的群聊拒绝修改。获得执行授权后可另行安排入会发言。',
      [...roomKeys, 'seatIds'], { ...roomIdentity,
        seatIds: { type: 'array', uniqueItems: true, items: commandId } }),
    withAgentCommand(method('renameRoom', 'design'), 'rename_collaboration_room',
      '修改群聊名称。', [...roomKeys, 'title'], { ...roomIdentity, title: commandLabel }),
    withAgentCommand(method('setRoomTopic', 'design'), 'set_collaboration_room_topic',
      '修改群聊议题。', [...roomKeys, 'topic'], { ...roomIdentity, topic: commandLabel }),
    withAgentCommand(method('setRoomMode', 'design'), 'set_collaboration_room_mode',
      '在执行模式 build 与讨论模式 plan 之间切换。', [...roomKeys, 'mode'],
      { ...roomIdentity, mode: { type: 'string', enum: ['build', 'plan'] } }),
    method('editRoomMessage', 'design'),
    method('deleteRoomMessage', 'administer'), method('resetRoomContext', 'administer'),
    method('compactRoomContext', 'administer'),
    withAgentCommand(method('deleteRoom', 'administer'), 'delete_collaboration_room',
      '删除指定群聊。正在运行或有未结束派发的群聊拒绝删除。', roomKeys, roomIdentity),
  ];
}

export function cycloneRoomHandlers(rooms: CycloneRoomService): Record<string, ModuleMethodHandler> {
  return {
    createRoom: handler(parseCreate, input => rooms.create(input)),
    joinRoom: handler(parseSeat, input => rooms.join(input.workshopId, input.roomId, input.seatId)),
    leaveRoom: handler(parseSeat, input => rooms.leave(input.workshopId, input.roomId, input.seatId)),
    setRoomParticipants: settingsHandler(parseParticipants, input => rooms.participants(
      input.workshopId, input.roomId, input.seatIds,
    )),
    renameRoom: settingsHandler(parseText('title'), input => rooms.rename(
      input.workshopId, input.roomId, input.value,
    )),
    setRoomTopic: settingsHandler(parseText('topic'), input => rooms.topic(
      input.workshopId, input.roomId, input.value,
    )),
    setRoomMode: settingsHandler(parseMode, input => rooms.mode(input.workshopId, input.roomId, input.mode)),
    editRoomMessage: handler(parseEdit, input => rooms.editMessage(
      input.workshopId, input.roomId, input.index, input.content, input.expectedMessage,
    )),
    deleteRoomMessage: handler(parseDelete, input => rooms.editMessage(
      input.workshopId, input.roomId, input.index, undefined, input.expectedMessage,
    )),
    resetRoomContext: handler(parseReset, (input, signal) => rooms.reset(
      input.workshopId, input.roomId, input.options, signal,
    )),
    compactRoomContext: handler(parseCompact, (input, signal) => rooms.reset(
      input.workshopId, input.roomId, { mode: 'summary', scope: input.scope }, signal,
    )),
    deleteRoom: handler(parseIdentityValue, async (input, _signal, audience) =>
      completedAgentCommand(audience, await rooms.remove(input.workshopId, input.roomId))),
  };
}

function method(id: string, permission: ModuleMethodManifest['permission']): ModuleMethodManifest {
  return { id, kind: 'command', permission, audiences,
    inputSchema: { type: 'object', additionalProperties: false }, output: { mode: 'inline' } };
}

function handler<T>(parse: (value: unknown) => T,
  invoke: (value: T, signal: AbortSignal | undefined, audience: string) => Promise<unknown>): ModuleMethodHandler {
  return { parse, invoke: async (context, input) => invoke(input as T, context.signal, context.audience) };
}

function settingsHandler<T>(parse: (value: unknown) => T,
  invoke: (input: T) => ReturnType<CycloneRoomService['participants']>): ModuleMethodHandler {
  return { parse, async invoke(context, input) {
    const room = await invoke(input as T);
    return context.audience !== 'agent' ? room : { status: 'completed', roomId: room.id,
      title: room.title, topic: room.topic, mode: room.mode ?? 'build', participantSeatIds: room.participantSeatIds };
  } };
}

function parseCreate(value: unknown): CreateRoomInput {
  const record = recordWith(value, [
    'workshopId', 'title', 'topic', 'participantSeatIds', 'mode',
  ]);
  return { workshopId: id(record.workshopId), ...optionalText(record, 'title'),
    ...optionalText(record, 'topic'),
    ...(record.participantSeatIds === undefined ? {} : {
      participantSeatIds: ids(record.participantSeatIds),
    }), ...(record.mode === undefined ? {} : { mode: mode(record.mode) }) };
}

function parseSeat(value: unknown) {
  const record = recordWith(value, ['workshopId', 'roomId', 'seatId']);
  return { ...identity(record), seatId: id(record.seatId) };
}

function parseParticipants(value: unknown) {
  const record = recordWith(value, ['workshopId', 'roomId', 'seatIds']);
  const seatIds = ids(record.seatIds);
  if (new Set(seatIds).size !== seatIds.length) throw invalidInput();
  return { ...identity(record), seatIds };
}

function parseText(field: string) {
  return (value: unknown): { workshopId: string; roomId: string; value: string } => {
    const record = recordWith(value, ['workshopId', 'roomId', field]);
    return { ...identity(record), value: text(record[field]) };
  };
}

function parseMode(value: unknown) {
  const record = recordWith(value, ['workshopId', 'roomId', 'mode']);
  return { ...identity(record), mode: mode(record.mode) };
}

function parseEdit(value: unknown) {
  const record = recordWith(value, ['workshopId', 'roomId', 'index', 'content', 'expectedMessage']);
  return { ...identity(record), index: index(record.index), content: rawText(record.content),
    expectedMessage: expectedMessage(record.expectedMessage) };
}

function parseDelete(value: unknown) {
  const record = recordWith(value, ['workshopId', 'roomId', 'index', 'expectedMessage']);
  return { ...identity(record), index: index(record.index),
    expectedMessage: expectedMessage(record.expectedMessage) };
}

function expectedMessage(value: unknown): ExpectedRoomMessage | undefined {
  if (value === undefined) return undefined;
  const record = recordWith(value, ['id', 'timestamp', 'speaker', 'content']);
  if (typeof record.timestamp !== 'number' || !Number.isFinite(record.timestamp)
    || typeof record.speaker !== 'string' || !record.speaker
    || typeof record.content !== 'string') throw invalidInput();
  return { ...(record.id === undefined ? {} : { id: id(record.id) }),
    timestamp: record.timestamp, speaker: record.speaker, content: record.content };
}

function parseReset(value: unknown): {
  workshopId: string;
  roomId: string;
  options: { mode: 'clear' | 'summary'; scope: 'public' | 'chair' | 'both' };
} {
  const record = recordWith(value, ['workshopId', 'roomId', 'mode', 'scope']);
  const scope = record.scope as 'public' | 'chair' | 'both';
  if (scope !== 'public' && scope !== 'chair' && scope !== 'both') throw invalidInput();
  return { ...identity(record), options: { scope, mode: resetMode(record.mode) } };
}

function parseIdentityValue(value: unknown) {
  return identity(recordWith(value, ['workshopId', 'roomId']));
}

function parseCompact(value: unknown): { workshopId: string; roomId: string; scope: 'public' | 'chair' | 'both' } {
  const record = recordWith(value, ['workshopId', 'roomId', 'scope']);
  const scope = record.scope === undefined ? 'public' : record.scope;
  if (scope !== 'public' && scope !== 'chair' && scope !== 'both') throw invalidInput();
  return { ...identity(record), scope };
}

function identity(record: Record<string, unknown>) {
  return { workshopId: id(record.workshopId), roomId: id(record.roomId) };
}

function recordWith(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidInput();
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some(key => !keys.includes(key))) throw invalidInput();
  return record;
}

function optionalText(record: Record<string, unknown>, key: string, trim = true) {
  return record[key] === undefined ? {} : { [key]: trim ? text(record[key]) : rawText(record[key]) };
}

function id(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/.test(value)) {
    throw invalidInput();
  }
  return value;
}

function ids(value: unknown): string[] {
  if (!Array.isArray(value)) throw invalidInput();
  return value.map(id);
}

function text(value: unknown): string {
  const result = rawText(value).trim();
  if (!result) throw invalidInput();
  return result;
}

function rawText(value: unknown): string {
  if (typeof value !== 'string' || value.length > 20_000) throw invalidInput();
  return value;
}

function mode(value: unknown): 'build' | 'plan' {
  if (value !== 'build' && value !== 'plan') throw invalidInput();
  return value;
}

function resetMode(value: unknown): 'clear' | 'summary' {
  if (value !== 'clear' && value !== 'summary') throw invalidInput();
  return value;
}

function index(value: unknown): number {
  if (!Number.isInteger(value) || (value as number) < 0) throw invalidInput();
  return value as number;
}

function invalidInput(): never {
  throw frameworkError({ code: 'CYCLONE_ROOM_INPUT_INVALID', kind: 'validation',
    message: '气旋群聊参数无效', source: 'cyclone.rooms', retryable: false });
}
