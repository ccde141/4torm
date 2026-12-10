import type { CollaborationContext, ModuleMethodHandler, ModuleMethodManifest } from '../../../engine/collaboration/contracts.js';
import { frameworkError } from '../../../engine/shared/framework-error.js';
import type { CycloneAgentExecutionService } from '../application/agent-execution.js';
import type { CycloneSupervisorService } from '../application/supervisor-service.js';

const id = { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$' };
const revision = { type: 'string', pattern: '^[a-f0-9]{64}$' };
const description = '先读取该目标会话的 pendingAsk、核对问题并使用它的 expectedPendingRevision，再提交明确授权的答复。返回已受理运行句柄，等待并核对执行结果。';

export function cycloneAgentAskManifests(seat: boolean, supervisor: boolean): ModuleMethodManifest[] {
  return [
    ...(seat ? [method('answerCollaborationSeatAsk', 'answer_collaboration_seat_ask',
      '代答工位的挂起询问。' + description, true)] : []),
    ...(supervisor ? [method('answerCollaborationSupervisorAsk', 'answer_collaboration_supervisor_ask',
      '代答工作室主管的挂起询问。' + description, false)] : []),
  ];
}

export function cycloneAgentAskHandlers(seats?: CycloneAgentExecutionService,
  supervisor?: CycloneSupervisorService): Record<string, ModuleMethodHandler> {
  const handlers: Record<string, ModuleMethodHandler> = {};
  if (seats) handlers.answerCollaborationSeatAsk = {
    parse: value => answerInput(value, true),
    invoke: async (context, input) => {
      const { workshopId, seatId, answer, expectedPendingRevision } = input as ReturnType<typeof answerInput>;
      const execution = await seats.answerSeat(workshopId, seatId!, answer,
        { source: author(context), expectedPendingRevision }, context.signal);
      return { ...execution, status: 'accepted' };
    },
  };
  if (supervisor) handlers.answerCollaborationSupervisorAsk = {
    parse: value => answerInput(value, false),
    invoke: async (context, input) => {
      const { workshopId, answer, expectedPendingRevision } = input as ReturnType<typeof answerInput>;
      const execution = await supervisor.answerDelegated(workshopId, answer,
        { source: author(context), expectedPendingRevision }, context.signal);
      return { ...execution, status: 'accepted' };
    },
  };
  return handlers;
}

function method(methodId: string, name: string, description: string, seat: boolean): ModuleMethodManifest {
  const properties = { workshopId: id, ...(seat ? { seatId: id } : {}),
    answer: { type: 'string', minLength: 1, maxLength: 20_000 }, expectedPendingRevision: revision };
  return { id: methodId, kind: 'command', permission: 'administer', audiences: ['agent'],
    agentTool: { name, description }, output: { mode: 'operation' },
    inputSchema: { type: 'object', additionalProperties: false, required: Object.keys(properties), properties } };
}

function author(context: CollaborationContext) {
  if (context.actor.type !== 'agent' || !context.actor.id.trim() || !context.requestId.trim()
    || context.requestId.length > 512) throw invalid();
  return { agentId: context.actor.id, requestId: context.requestId };
}

function answerInput(value: unknown, seat: boolean) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const item = value as Record<string, unknown>;
  const fields = ['workshopId', 'answer', 'expectedPendingRevision', ...(seat ? ['seatId'] : [])];
  if (Object.keys(item).some(key => !fields.includes(key)) || typeof item.answer !== 'string'
    || !item.answer.trim() || item.answer.length > 20_000
    || typeof item.expectedPendingRevision !== 'string' || !new RegExp(revision.pattern).test(item.expectedPendingRevision)) throw invalid();
  return { workshopId: identifier(item.workshopId), seatId: seat ? identifier(item.seatId) : undefined,
    answer: item.answer.trim(), expectedPendingRevision: item.expectedPendingRevision };
}
function identifier(value: unknown): string {
  if (typeof value !== 'string' || !new RegExp(id.pattern).test(value)) throw invalid();
  return value;
}
function invalid() {
  return frameworkError({ code: 'CYCLONE_AGENT_ASK_INPUT_INVALID', kind: 'validation', source: 'cyclone.agent-ask',
    retryable: false, message: '代答输入无效，请提供当前挂起询问版本及答复' });
}
