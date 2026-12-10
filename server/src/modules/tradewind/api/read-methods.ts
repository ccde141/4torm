import type { ModuleMethodHandler, ModuleMethodManifest } from '../../../engine/collaboration/contracts.js';
import { frameworkError } from '../../../engine/shared/framework-error.js';
import type { TradewindReadPort, TradewindReadIdentity } from '../application/read-port.js';
import { humanGateReviewer } from '../application/execution-commands.js';

const names = ['readNodeStatuses', 'readNodeStatus', 'readNodeSnapshot', 'readMeetingStatus'];

export function tradewindReadManifests(): ModuleMethodManifest[] {
  return [...names.map((id): ModuleMethodManifest => ({ id, kind: 'query', permission: 'observe',
    audiences: ['human', 'internal'], inputSchema: { type: 'object', additionalProperties: false,
      ...(id === 'readNodeStatuses' ? {} : { required: ['nodeId'] }), properties: {
        executionId: { type: 'string', minLength: 1 }, workflowId: { type: 'string', minLength: 1 },
        ...(id === 'readNodeStatuses' ? {} : { nodeId: { type: 'string', minLength: 1 } }),
      } },
    output: { mode: 'inline' },
  })), { id: 'readAgentNodeConversation', kind: 'query', permission: 'observe',
    audiences: ['agent', 'internal'],
    agentTool: { name: 'read_workflow_node', description: '读取节点对话及当前回复快照。对等待中的人类关卡返回待审信封正文，沿 humanGate.nextCursor 作为 envelopeCursor 续读，末页返回本次审查的 reviewRevision。' },
    inputSchema: { type: 'object', additionalProperties: false,
      required: ['workflowId', 'executionId', 'nodeId'], properties: {
        workflowId: { type: 'string', minLength: 1 },
        executionId: { type: 'string', minLength: 1 },
        nodeId: { type: 'string', minLength: 1 },
        limit: { type: 'integer', minimum: 1, maximum: 20 },
        envelopeCursor: { type: 'string', maxLength: 96 },
      } },
    output: { mode: 'inline', budget: { items: { default: 8, max: 20 },
      textChars: { default: 6_000, max: 12_000 }, textLines: { default: 100, max: 200 } } },
  }, { id: 'readAgentMeetingConversation', kind: 'query', permission: 'observe',
    audiences: ['agent', 'internal'],
    agentTool: { name: 'read_workflow_meeting', description: '限量读取信风会议公共讨论或获准的会长私聊。正在运行的会议返回轮次、活动 runId、完整发言顺序和可加入节点；调序提交完整 participantOrder，中止提交当前 runId。会长始终以 chairAgentId 标识，只有唯一绑定节点时才有 chairNodeId。归档仅含公聊。' },
    inputSchema: { type: 'object', additionalProperties: false,
      required: ['workflowId', 'executionId', 'nodeId'], properties: {
        workflowId: { type: 'string', minLength: 1 },
        executionId: { type: 'string', minLength: 1 },
        nodeId: { type: 'string', minLength: 1 },
        scope: { enum: ['public', 'chair'] },
        limit: { type: 'integer', minimum: 1, maximum: 20 },
        round: { type: 'integer', minimum: 1 },
      } },
    output: { mode: 'inline', budget: { items: { default: 8, max: 20 },
      textChars: { default: 6_000, max: 12_000 }, textLines: { default: 100, max: 200 } } },
  }];
}

export function tradewindReadHandlers(port: TradewindReadPort): Record<string, ModuleMethodHandler> {
  return {
    readNodeStatuses: { parse: parseIdentity, invoke: async (_context, input) => port.nodeStatuses(input as TradewindReadIdentity) },
    readNodeStatus: node((nodeId, identity) => port.nodeStatus(nodeId, identity)),
    readNodeSnapshot: node((nodeId, identity) => port.nodeSnapshot(nodeId, identity)),
    readMeetingStatus: node((nodeId, identity) => port.meetingStatus(nodeId, identity)),
    readAgentNodeConversation: {
      parse: parseConversation,
      invoke: (context, input) => port.agentNodeConversation(input as ReturnType<typeof parseConversation>,
        humanGateReviewer(context)),
    },
    readAgentMeetingConversation: {
      parse: parseMeetingConversation,
      invoke: (_context, input) => port.agentMeetingConversation(
        input as ReturnType<typeof parseMeetingConversation>),
    },
  };
}

function parseMeetingConversation(value: unknown) {
  const item = record(value);
  if (Object.keys(item).some(key => ![
    'workflowId', 'executionId', 'nodeId', 'scope', 'limit', 'round',
  ].includes(key))) throw invalid();
  const base = parseConversation({ workflowId: item.workflowId,
    executionId: item.executionId, nodeId: item.nodeId, limit: item.limit });
  if (item.scope !== undefined && item.scope !== 'public' && item.scope !== 'chair') throw invalid();
  const scope = item.scope === 'chair' ? 'chair' as const : 'public' as const;
  if (item.round !== undefined && (!Number.isInteger(item.round)
    || Number(item.round) < 1 || Number(item.round) > 1_000_000)) throw invalid();
  return { ...base, scope, ...(item.round === undefined ? {} : { round: Number(item.round) }) };
}

function parseConversation(value: unknown) {
  const item = record(value);
  if (Object.keys(item).some(key => !['workflowId', 'executionId', 'nodeId', 'limit', 'envelopeCursor'].includes(key))) {
    throw invalid();
  }
  const workflowId = identifier(item.workflowId);
  const executionId = identifier(item.executionId);
  const nodeId = identifier(item.nodeId);
  const limit = item.limit === undefined ? 8 : item.limit;
  if (!Number.isInteger(limit) || Number(limit) < 1 || Number(limit) > 20) throw invalid();
  const { envelopeCursor } = item;
  if (envelopeCursor !== undefined && (typeof envelopeCursor !== 'string' || !/^\d{1,15}\.[a-f0-9]{64}$/.test(envelopeCursor))) {
    throw invalid();
  }
  return { workflowId, executionId, nodeId, limit: Number(limit), ...(envelopeCursor && { envelopeCursor }) };
}

function identifier(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/.test(value)) throw invalid();
  return value;
}

function node(invoke: (nodeId: string, identity: TradewindReadIdentity) => Promise<unknown> | unknown): ModuleMethodHandler {
  return { parse: parseNode,
    invoke: async (_context, input) => {
      const { nodeId, ...identity } = input as ReturnType<typeof parseNode>;
      return invoke(nodeId, identity);
    } };
}

function parseIdentity(value: unknown): TradewindReadIdentity {
  const item = record(value);
  if (Object.keys(item).some(key => key !== 'executionId' && key !== 'workflowId')) throw invalid();
  return { ...(item.executionId === undefined ? {} : { executionId: identifier(item.executionId) }),
    ...(item.workflowId === undefined ? {} : { workflowId: identifier(item.workflowId) }) };
}

function parseNode(value: unknown): { nodeId: string } & TradewindReadIdentity {
  const item = record(value);
  const { nodeId, ...identity } = item;
  return { nodeId: identifier(nodeId), ...parseIdentity(identity) };
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  return value as Record<string, unknown>;
}

function invalid(): never {
  throw frameworkError({ code: 'TRADEWIND_READ_INPUT_INVALID', kind: 'validation',
    message: '信风读取参数无效', source: 'tradewind.read', retryable: false });
}
