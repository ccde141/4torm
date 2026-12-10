import path from 'node:path';
import type { ModuleMethodHandler, ModuleMethodManifest } from '../../../engine/collaboration/contracts.js';
import { frameworkError } from '../../../engine/shared/framework-error.js';
import type { CycloneRoomService } from '../application/room-service.js';
import type { CycloneSeatService } from '../application/seat-service.js';
import type { CycloneSupervisorService } from '../application/supervisor-service.js';

const id = { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$' };
const mode = { type: 'string', enum: ['clear', 'summary'] };
const scope = { type: 'string', enum: ['public', 'chair'] };
const forcePending = { type: 'boolean' };
const workshop = { workshopId: id };
const seat = { ...workshop, seatId: id };
const room = { ...workshop, roomId: id, scope };

export function cycloneAgentContextManifests(hasSupervisor: boolean): ModuleMethodManifest[] {
  return [
    command('compactCollaborationSeat', 'compact_collaboration_seat', 'intervene', seat,
      '压缩指定工位的私聊。等待原文归档和摘要落盘后返回 completed；工位忙碌或存在挂起提问时拒绝。'),
    command('compactCollaborationRoom', 'compact_collaboration_room', 'intervene', room,
      '压缩指定群聊的一种会话。scope=public 仅公聊；scope=chair 仅会议助理私聊。原文归档与摘要落盘后返回 completed。'),
    command('resetCollaborationSeat', 'reset_collaboration_seat', 'administer', { ...seat, mode, forcePending },
      '归档工位私聊后重置。clear 清空上下文；summary 保留摘要。仅明确授权丢弃挂起询问时才传 forcePending=true。', Object.keys({ ...seat, mode })),
    command('resetCollaborationRoom', 'reset_collaboration_room', 'administer', { ...room, mode },
      '先归档指定 scope 的会话，再清空或保留摘要。仅作用于公聊 public 或会议助理私聊 chair。'),
    ...(hasSupervisor ? [
      command('compactCollaborationSupervisor', 'compact_collaboration_supervisor', 'intervene', workshop,
        '压缩工作室主管会话。等待原文归档与摘要落盘后返回 completed；主管忙碌或处于挂起询问时拒绝。'),
      command('resetCollaborationSupervisor', 'reset_collaboration_supervisor', 'administer', { ...workshop, mode },
        '先归档主管会话，再清空或保留摘要。存在挂起询问时，先处理该问题。'),
    ] : []),
  ];
}

export function cycloneAgentContextHandlers(seats: CycloneSeatService, rooms: CycloneRoomService,
  supervisor?: CycloneSupervisorService): Record<string, ModuleMethodHandler> {
  function seatHandler(reset: boolean): ModuleMethodHandler {
    return { parse: input => {
      const item = exact(input, reset ? ['workshopId', 'seatId', 'mode', 'forcePending'] : ['workshopId', 'seatId']);
      if (item.forcePending !== undefined && typeof item.forcePending !== 'boolean') throw invalid();
      return { workshopId: identifier(item.workshopId), seatId: identifier(item.seatId),
        mode: reset ? resetMode(item.mode) : 'summary' as const,
        forcePending: item.forcePending as boolean | undefined };
    }, invoke: async (context, input) => {
      const { workshopId, seatId, mode, forcePending } = input as Parameters<typeof seats.reset>[2]
        & { workshopId: string; seatId: string };
      const result = await seats.reset(workshopId, seatId, { mode, forcePending }, context.signal);
      return { workshopId, seatId, mode, ...receipt(result.archivePath, result.archivedCount, result.remainingCount, result.summary) };
    } };
  }

  function roomHandler(reset: boolean): ModuleMethodHandler {
    return { parse: input => {
      const item = exact(input, reset ? ['workshopId', 'roomId', 'scope', 'mode'] : ['workshopId', 'roomId', 'scope']);
      if (item.scope !== 'public' && item.scope !== 'chair') throw invalid();
      return { workshopId: identifier(item.workshopId), roomId: identifier(item.roomId), scope: item.scope,
        mode: reset ? resetMode(item.mode) : 'summary' as const };
    }, invoke: async (context, input) => {
      const { workshopId, roomId, scope, mode } = input as {
        workshopId: string; roomId: string; scope: 'public' | 'chair'; mode: 'clear' | 'summary';
      };
      const result = await rooms.reset(workshopId, roomId, { scope, mode, isolateScope: true }, context.signal);
      return { workshopId, roomId, scope, mode, ...(scope === 'public'
        ? receipt(result.archivePath, result.archivedPublicCount, result.remainingPublicCount, result.publicSummaryUpdated)
        : receipt(result.archivePath, result.archivedChairCount, result.remainingChairCount, result.chairSummaryUpdated)) };
    } };
  }

  function supervisorHandler(service: CycloneSupervisorService, reset: boolean): ModuleMethodHandler {
    return { parse: input => {
      const item = exact(input, reset ? ['workshopId', 'mode'] : ['workshopId']);
      return { workshopId: identifier(item.workshopId), mode: reset ? resetMode(item.mode) : 'summary' as const };
    }, invoke: async (context, input) => {
      const { workshopId, mode } = input as { workshopId: string; mode: 'clear' | 'summary' };
      const result = await service.reset(workshopId, mode, context.signal);
      return { workshopId, mode, ...receipt(result.archivePath, result.archivedCount, result.remainingCount, result.summary) };
    } };
  }
  return {
    compactCollaborationSeat: seatHandler(false), resetCollaborationSeat: seatHandler(true),
    compactCollaborationRoom: roomHandler(false), resetCollaborationRoom: roomHandler(true),
    ...(supervisor ? { compactCollaborationSupervisor: supervisorHandler(supervisor, false),
      resetCollaborationSupervisor: supervisorHandler(supervisor, true) } : {}),
  };
}

function receipt(archivePath: string | undefined, archivedCount: number | undefined, remainingCount: number,
  summaryUpdated: boolean) {
  if (!archivePath || archivedCount === undefined) throw frameworkError({
    code: 'CYCLONE_CONTEXT_ARCHIVE_UNVERIFIED', kind: 'io', source: 'cyclone.agent-context', retryable: false,
    message: '未取得已归档的会话回执，请重新读取当前会话状态',
  });
  return { status: 'completed', archiveId: path.basename(archivePath), archivedCount, remainingCount, summaryUpdated };
}

function command(methodId: string, name: string, permission: 'intervene' | 'administer',
  properties: Record<string, unknown>, description: string, required = Object.keys(properties)): ModuleMethodManifest {
  return { id: methodId, kind: 'command', permission, audiences: ['agent'],
    agentTool: { name, description }, output: { mode: 'inline' },
    inputSchema: { type: 'object', additionalProperties: false, properties, required } };
}

function exact(value: unknown, fields: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const item = value as Record<string, unknown>;
  if (Object.keys(item).some(key => !fields.includes(key))) throw invalid();
  return item;
}
function identifier(value: unknown): string {
  if (typeof value !== 'string' || !new RegExp(id.pattern).test(value)) throw invalid();
  return value;
}
function resetMode(value: unknown): 'clear' | 'summary' {
  if (value !== 'clear' && value !== 'summary') throw invalid();
  return value;
}
function invalid() {
  return frameworkError({ code: 'CYCLONE_AGENT_CONTEXT_INPUT_INVALID', kind: 'validation',
    source: 'cyclone.agent-context', retryable: false, message: '气旋会话管理参数无效，请核对目标与范围' });
}
