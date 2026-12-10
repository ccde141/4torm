import { frameworkError } from '../../../engine/shared/framework-error.js';
import type { ModuleMethodHandler, ModuleMethodManifest } from '../../../engine/collaboration/contracts.js';
import type { MeetingContextTarget, TradewindContextCommands } from '../application/context-commands.js';
import type { MeetingIdentity } from '../application/meeting-commands.js';
import { identifier, record } from '../runtime/history-storage.js';

const identity = { executionId: { type: 'string' }, nodeId: { type: 'string' } };
const scoped = { ...identity, scope: { type: 'string', enum: ['public', 'chair'] } };

export function tradewindContextManifests(): ModuleMethodManifest[] {
  return [
    command('compactWorkflowNode', 'compact_workflow_node', 'intervene', identity,
      '压缩当前 Agent 节点的上下文。等摘要写入归档后返回 completed、压缩前后上下文消息数和摘要更新标记。节点正忙或暂停时返回冲突。'),
    command('compactWorkflowMeeting', 'compact_workflow_meeting', 'intervene', scoped,
      '指定 public 公聊或 chair 会长私聊，主动压缩对应上下文。等摘要落盘后返回 completed、压缩前后上下文消息数和摘要更新标记。会话忙碌时返回冲突。'),
    command('resetWorkflowMeeting', 'reset_workflow_meeting', 'administer', scoped,
      '清空指定会议的公聊或会长私聊上下文。先归档原文再清空，在落盘后返回 completed 和归档标识。只影响指定会话。'),
  ];
}

export function tradewindContextHandlers(commands: TradewindContextCommands): Record<string, ModuleMethodHandler> {
  return {
    compactWorkflowNode: {
      parse: input => parse(input, false),
      invoke: (context, input) => commands.compactNode(input as MeetingIdentity, context.signal),
    },
    compactWorkflowMeeting: {
      parse: input => parse(input, true),
      invoke: (context, input) => commands.compactMeeting(input as MeetingContextTarget, context.signal),
    },
    resetWorkflowMeeting: {
      parse: input => parse(input, true),
      invoke: (context, input) => commands.resetMeeting(input as MeetingContextTarget, context.signal),
    },
  };
}

function command(id: string, name: string, permission: 'intervene' | 'administer',
  properties: typeof identity | typeof scoped, description: string): ModuleMethodManifest {
  return { id, kind: 'command', permission, audiences: ['human', 'agent', 'internal'],
    agentTool: { name, description }, output: { mode: 'inline' },
    inputSchema: { type: 'object', additionalProperties: false, properties, required: Object.keys(properties) } };
}

function parse(input: unknown, requireScope: boolean): MeetingIdentity | MeetingContextTarget {
  const keys = Object.keys(requireScope ? scoped : identity);
  if (!record(input) || Object.keys(input).some(key => !keys.includes(key))
    || !identifier(input.executionId) || !identifier(input.nodeId)
    || (requireScope && input.scope !== 'public' && input.scope !== 'chair')) throw frameworkError({
    code: 'TRADEWIND_CONTEXT_INPUT_INVALID', kind: 'validation',
    message: '需要有效的运行标识、节点标识及适用的会话范围', source: 'tradewind.context', retryable: false,
  });
  const { executionId, nodeId, scope } = input;
  return { executionId, nodeId, ...(requireScope ? { scope: scope as MeetingContextTarget['scope'] } : {}) };
}
