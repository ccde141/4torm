import type {
  ModuleMethodHandler,
  ModuleMethodManifest,
} from '../../../engine/collaboration/contracts.js';
import { frameworkError } from '../../../engine/shared/framework-error.js';
import type {
  CollaborationGroupMember,
  CreateCollaborationGroupInput,
  CycloneCollaborationService,
} from '../application/collaboration-service.js';
import type { CycloneCollaborationRoundService, StartCollaborationRoundInput } from '../application/collaboration-round.js';
import type { StartRoomIntroductionInput } from '../application/room-introduction.js';
import { parseCycloneIntroductions } from './stream-port.js';

const textSchema = { type: 'string', minLength: 1, maxLength: 2_000 };
const idSchema = { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$' };
const introductions = { type: 'array', maxItems: 12, items: { type: 'object', additionalProperties: false,
  required: ['seatId', 'behavior'], properties: { seatId: idSchema, behavior: { enum: ['summary', 'intro', 'none'] } } } };

export function cycloneCollaborationManifests(includeRound = false): ModuleMethodManifest[] {
  const methods: ModuleMethodManifest[] = [{
    id: 'createCollaborationGroup', kind: 'command', permission: 'design',
    audiences: ['human', 'agent', 'internal'],
    agentTool: {
      name: 'create_collaboration_group',
      description: '只填 title 可创建空工作室。可选 members 绑定已有 Agent 成为工位、可选 room 创建共享群聊；不会自动启动执行。创建后用实际 workshopId 继续编排。',
    },
    inputSchema: {
      type: 'object', additionalProperties: false,
      required: ['title'],
      properties: {
        title: textSchema, chairAgentId: idSchema, supervisorAgentId: idSchema,
        supervisorRolePrompt: { type: 'string', maxLength: 2_000 },
        members: {
          type: 'array', maxItems: 12,
          items: {
            type: 'object', additionalProperties: false, required: ['agentId', 'title'],
            properties: {
              agentId: idSchema, title: textSchema, rolePrompt: textSchema,
              duty: textSchema, overrideAgentRole: { type: 'boolean' },
            },
          },
        },
        room: {
          type: 'object', additionalProperties: false, required: ['title', 'topic'],
          properties: {
            title: textSchema, topic: textSchema,
            mode: { type: 'string', enum: ['build', 'plan'] },
          },
        },
      },
    },
    output: { mode: 'inline', budget: { items: { default: 20, max: 40 } } },
  }, {
    id: 'readCollaborationGroup', kind: 'query', permission: 'observe',
    audiences: ['agent', 'internal'],
    agentTool: {
      name: 'read_collaboration_group',
      description: '读取工作室工位、群聊与最近公共发言；协作图的分组和连线另用 read_collaboration_structure 分页读取。输出受中心预算限制。',
    },
    inputSchema: { type: 'object', additionalProperties: false, required: ['workshopId'],
      properties: { workshopId: idSchema } },
    output: { mode: 'inline', budget: {
      items: { default: 20, max: 50 }, textChars: { default: 8_000, max: 16_000 },
      textLines: { default: 160, max: 320 },
    } },
  }];
  if (includeRound) methods.push({
    id: 'startCollaborationRound', kind: 'command', permission: 'execute',
    audiences: ['agent', 'internal'],
    agentTool: {
      name: 'start_collaboration_round',
      description: '在现有气旋群聊启动公共协作，返回运行句柄。可指定现有成员先作近况摘要（summary）、自我介绍（intro）或静默（none）。',
    },
    inputSchema: { type: 'object', additionalProperties: false,
      required: ['workshopId', 'roomId', 'message'], properties: {
        workshopId: idSchema, roomId: idSchema,
        message: { type: 'string', minLength: 1, maxLength: 20_000 },
        intros: introductions,
      } },
    output: { mode: 'operation' },
  }, {
    id: 'startCollaborationRoomIntroduction', kind: 'command', permission: 'execute',
    audiences: ['agent', 'internal'],
    agentTool: { name: 'start_collaboration_room_introduction',
      description: '在建房或调整成员后，按指定顺序发起现有成员的入会发言。summary 分享工位近况，intro 仅自我介绍，none 静默。返回运行句柄。' },
    inputSchema: { type: 'object', additionalProperties: false,
      required: ['workshopId', 'roomId', 'intros'], properties: { workshopId: idSchema, roomId: idSchema, intros: introductions } },
    output: { mode: 'operation' },
  });
  return methods;
}

export function cycloneCollaborationHandlers(
  collaborations: CycloneCollaborationService,
  rounds?: CycloneCollaborationRoundService,
): Record<string, ModuleMethodHandler> {
  return {
    createCollaborationGroup: {
      parse: parseGroup,
      invoke: async (_context, input) => collaborations.create(input as CreateCollaborationGroupInput),
    },
    readCollaborationGroup: {
      parse: parseWorkshop,
      invoke: (context, input) => collaborations.read(
        (input as { workshopId: string }).workshopId, context.budget,
      ),
    },
    ...(rounds ? { startCollaborationRound: {
      parse: parseRound,
      invoke: (_context, input) => rounds.start(input as StartCollaborationRoundInput),
    }, startCollaborationRoomIntroduction: {
      parse: parseIntroduction,
      invoke: (_context, input) => rounds.introduce(input as StartRoomIntroductionInput),
    } } : {}),
  };
}

function parseRound(value: unknown): StartCollaborationRoundInput {
  const record = exactRecord(value, ['workshopId', 'roomId', 'message', 'intros']);
  const message = text(record.message, 20_000);
  return { workshopId: id(record.workshopId), roomId: id(record.roomId), message,
    ...(record.intros === undefined ? {} : { intros: parseCycloneIntroductions(record.intros) }) };
}

function parseIntroduction(value: unknown): StartRoomIntroductionInput {
  const record = exactRecord(value, ['workshopId', 'roomId', 'intros']);
  return { workshopId: id(record.workshopId), roomId: id(record.roomId), intros: parseCycloneIntroductions(record.intros) };
}

function parseWorkshop(value: unknown): { workshopId: string } {
  const record = exactRecord(value, ['workshopId']);
  return { workshopId: id(record.workshopId) };
}

function parseGroup(value: unknown): CreateCollaborationGroupInput {
  const record = exactRecord(value, ['title', 'chairAgentId', 'supervisorAgentId', 'supervisorRolePrompt', 'members', 'room']);
  if (record.supervisorRolePrompt !== undefined && record.supervisorAgentId === undefined) throw invalidInput();
  if (record.supervisorRolePrompt !== undefined && (typeof record.supervisorRolePrompt !== 'string'
    || record.supervisorRolePrompt.length > 2_000)) throw invalidInput();
  const members = record.members === undefined ? [] : record.members;
  if (!Array.isArray(members) || members.length > 12) {
    throw invalidInput();
  }
  const room = record.room === undefined ? undefined : exactRecord(record.room, ['title', 'topic', 'mode']);
  return {
    title: text(record.title),
    ...(record.chairAgentId === undefined ? {} : { chairAgentId: id(record.chairAgentId) }),
    ...(record.supervisorAgentId === undefined ? {} : { supervisorAgentId: id(record.supervisorAgentId),
      supervisorRolePrompt: String(record.supervisorRolePrompt ?? '').trim() }),
    members: members.map(member),
    ...(room && { room: {
      title: text(room.title), topic: text(room.topic),
      ...(room.mode === undefined ? {} : { mode: mode(room.mode) }),
    } }),
  };
}

function member(value: unknown): CollaborationGroupMember {
  const record = exactRecord(value, [
    'agentId', 'title', 'rolePrompt', 'duty', 'overrideAgentRole',
  ]);
  return {
    agentId: id(record.agentId), title: text(record.title),
    ...optionalText(record, 'rolePrompt'), ...optionalText(record, 'duty'),
    ...(record.overrideAgentRole === undefined ? {} : {
      overrideAgentRole: bool(record.overrideAgentRole),
    }),
  };
}

function exactRecord(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidInput();
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some(key => !keys.includes(key))) throw invalidInput();
  return record;
}

function id(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/.test(value)) {
    throw invalidInput();
  }
  return value;
}

function text(value: unknown, maxLength = 2_000): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength) throw invalidInput();
  return value.trim();
}

function optionalText(record: Record<string, unknown>, key: string): Record<string, string> {
  return record[key] === undefined ? {} : { [key]: text(record[key]) };
}

function bool(value: unknown): boolean {
  if (typeof value !== 'boolean') throw invalidInput();
  return value;
}

function mode(value: unknown): 'build' | 'plan' {
  if (value !== 'build' && value !== 'plan') throw invalidInput();
  return value;
}

function invalidInput(): never {
  throw frameworkError({
    code: 'CYCLONE_GROUP_INPUT_INVALID', kind: 'validation', message: '气旋协作组参数无效',
    source: 'cyclone.collaborations', retryable: false,
  });
}
