import type { CollaborationContext, ModuleMethodHandler, ModuleMethodManifest } from '../../../engine/collaboration/contracts.js';
import type { BulletinOp } from '../../../engine/cyclone/bulletin.js';
import { frameworkError } from '../../../engine/shared/framework-error.js';
import type { CycloneAgentBulletinService } from '../application/agent-bulletin-service.js';

const id = { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$' };
const entryText = { type: 'string', minLength: 1, maxLength: 1_200 };
const audiences: ModuleMethodManifest['audiences'] = ['agent', 'internal'];

export function cycloneAgentBulletinManifests(): ModuleMethodManifest[] {
  return [{
    id: 'readCollaborationBulletin', kind: 'query', permission: 'observe',
    audiences: ['agent', 'internal'],
    agentTool: { name: 'read_collaboration_bulletin',
      description: '分页读取气旋工作室公告板当前条目。获管理授权时可用 view:history 查看变更序号及撤回依据。' },
    inputSchema: { type: 'object', additionalProperties: false,
      required: ['workshopId'], properties: {
        workshopId: id, limit: { type: 'integer', minimum: 1, maximum: 20 },
        cursor: { type: 'string', maxLength: 80 },
        view: { type: 'string', enum: ['entries', 'history'] },
      } },
    output: { mode: 'inline', budget: { items: { default: 20, max: 20 },
      textChars: { default: 30_000, max: 30_000 } } },
  }, {
    id: 'postCollaborationBulletin', kind: 'command', permission: 'design',
    audiences: ['agent', 'internal'],
    agentTool: { name: 'post_collaboration_bulletin',
      description: '向气旋公告板追加一条信息；作者由框架记录当前执行身份，不能改写或删除旧条目。' },
    inputSchema: { type: 'object', additionalProperties: false,
      required: ['workshopId', 'text'], properties: {
        workshopId: id, text: entryText,
      } },
    output: { mode: 'inline' },
  }, {
    id: 'updateCollaborationBulletin', kind: 'command', permission: 'intervene', audiences,
    agentTool: { name: 'update_collaboration_bulletin',
      description: '批量新增、更新、移除或恢复本工作室公告。先核对条目 ID；整批落盘后返回实际变更序号与条目 ID，执行身份由框架记录。' },
    inputSchema: { type: 'object', additionalProperties: false, required: ['workshopId', 'operations'],
      properties: { workshopId: id, operations: { type: 'array', minItems: 1, maxItems: 50, items: {
        type: 'object', additionalProperties: false, required: ['op'], properties: {
          op: { type: 'string', enum: ['add', 'update', 'remove', 'restore'] }, id, text: entryText,
        },
      } } } },
    output: { mode: 'inline' },
  }, {
    id: 'revertCollaborationBulletin', kind: 'command', permission: 'administer', audiences,
    agentTool: { name: 'revert_collaboration_bulletin',
      description: '撤回公告条目的一次变更并返回新的序号。先核对公告历史；如需明确撤回较早的变更，携带该条目当前最新的 expectedLatestSequence。历史已经变化时返回冲突。' },
    inputSchema: { type: 'object', additionalProperties: false, required: ['workshopId', 'sequence'],
      properties: { workshopId: id, sequence: { type: 'integer', minimum: 1 },
        expectedLatestSequence: { type: 'integer', minimum: 1 } } },
    output: { mode: 'inline' },
  }];
}

export function cycloneAgentBulletinHandlers(
  service: CycloneAgentBulletinService,
): Record<string, ModuleMethodHandler> {
  return {
    readCollaborationBulletin: { parse: parseRead, invoke: (context, input) => {
      const { workshopId, limit, cursor, view } = input as ReturnType<typeof parseRead>;
      if (view === 'history') {
        if (!canAdminister(context)) throw missingManagementGrant();
        return service.history(workshopId, limit, cursor);
      }
      return service.read(workshopId, limit, cursor);
    } },
    postCollaborationBulletin: { parse: parsePost, invoke: (context, input) => {
      if (context.actor.type !== 'agent') throw invalidActor();
      const { workshopId, text } = input as ReturnType<typeof parsePost>;
      return service.post(workshopId, text, context.actor.id,
        context.audience === 'internal' && context.requestId.startsWith('supervisor:') ? 'supervisor' : 'agent');
    } },
    updateCollaborationBulletin: { parse: parseUpdate, invoke: (context, input) => {
      if (context.actor.type !== 'agent') throw invalidActor();
      const { workshopId, operations } = input as ReturnType<typeof parseUpdate>;
      if (isSupervisor(context) && !canAdminister(context)
        && operations.some(operation => operation.op === 'remove' || operation.op === 'restore')) {
        throw missingManagementGrant();
      }
      return service.update(workshopId, operations, context.actor.id, isSupervisor(context) ? 'supervisor' : 'agent');
    } },
    revertCollaborationBulletin: { parse: parseRevert, invoke: (context, input) => {
      if (context.actor.type !== 'agent') throw invalidActor();
      const { workshopId, sequence, expectedLatestSequence } = input as ReturnType<typeof parseRevert>;
      return service.revert(workshopId, sequence, context.actor.id, isSupervisor(context) ? 'supervisor' : 'agent',
        expectedLatestSequence);
    } },
  };
}

function parseRead(value: unknown) {
  const item = exact(value, ['workshopId', 'limit', 'cursor', 'view']);
  const { view } = item;
  if (view !== undefined && view !== 'entries' && view !== 'history') throw invalid();
  return { workshopId: identifier(item.workshopId),
    ...(item.limit === undefined ? {} : { limit: integer(item.limit) }),
    ...(item.cursor === undefined ? {} : { cursor: cursor(item.cursor) }), view };
}

function parsePost(value: unknown) {
  const item = exact(value, ['workshopId', 'text']);
  return { workshopId: identifier(item.workshopId), text: postText(item.text) };
}

function parseUpdate(value: unknown) {
  const item = exact(value, ['workshopId', 'operations']);
  if (!Array.isArray(item.operations) || item.operations.length < 1 || item.operations.length > 50) throw invalid();
  return { workshopId: identifier(item.workshopId), operations: item.operations.map(parseOperation) };
}

function parseOperation(value: unknown): BulletinOp {
  const item = exact(value, ['op', 'id', 'text']);
  if (item.op === 'add' && item.id === undefined) return { op: 'add', text: postText(item.text) };
  if (item.op === 'remove' && item.text === undefined) return { op: 'remove', id: identifier(item.id) };
  if (item.op === 'update' || item.op === 'restore') {
    return { op: item.op, id: identifier(item.id), text: postText(item.text) };
  }
  throw invalid();
}

function parseRevert(value: unknown) {
  const item = exact(value, ['workshopId', 'sequence', 'expectedLatestSequence']);
  if (!Number.isSafeInteger(item.sequence) || (item.sequence as number) < 1) throw invalid();
  const sequence = item.sequence as number;
  const { expectedLatestSequence } = item;
  if (expectedLatestSequence !== undefined && (typeof expectedLatestSequence !== 'number'
    || !Number.isSafeInteger(expectedLatestSequence) || expectedLatestSequence < sequence)) throw invalid();
  return { workshopId: identifier(item.workshopId), sequence, expectedLatestSequence };
}

function isSupervisor(context: CollaborationContext) {
  return context.audience === 'internal' && context.requestId.startsWith('supervisor:');
}

function canAdminister(context: CollaborationContext) {
  return context.delegationAdminister === true || context.permissions.has('administer');
}

function exact(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const item = value as Record<string, unknown>;
  if (Object.keys(item).some(key => !keys.includes(key))) throw invalid();
  return item;
}

function identifier(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/.test(value)) {
    throw invalid();
  }
  return value;
}

function integer(value: unknown): number {
  if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > 20) throw invalid();
  return value as number;
}

function cursor(value: unknown): string {
  if (typeof value !== 'string' || value.length > 80) throw invalid();
  return value;
}

function postText(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 1_200) throw invalid();
  return value.trim();
}

function invalid() {
  return frameworkError({ code: 'CYCLONE_BULLETIN_AGENT_INPUT_INVALID',
    kind: 'validation', message: '气旋公告参数无效',
    source: 'cyclone.agent-bulletin', retryable: false });
}

function invalidActor() {
  return frameworkError({ code: 'CYCLONE_BULLETIN_ACTOR_INVALID',
    kind: 'permission', message: '公告写入需要 Agent 身份',
    source: 'cyclone.agent-bulletin', retryable: false });
}

function missingManagementGrant() {
  return frameworkError({ code: 'CYCLONE_BULLETIN_ADMINISTRATION_REQUIRED', kind: 'permission',
    message: '此公告操作需要管理授权', source: 'cyclone.agent-bulletin', retryable: false });
}
