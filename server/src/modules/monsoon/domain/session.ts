import { parseModelUsageProgress, type ModelUsageProgress } from '../../../engine/shared/model-request-usage.js';
import { isMonsoonCollaborationMode, type MonsoonCollaborationMode } from '../../../shared/monsoon-collaboration.js';
import { MAX_MESSAGE_IMAGES, type MonsoonImageOmission } from '../../../shared/monsoon-attachments.js';
import { isMonsoonSessionTier, type MonsoonSessionTier } from '../../../shared/monsoon-session-organization.js';

export interface MonsoonTokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface MonsoonMessage extends Record<string, unknown> {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: string;
  imageOmission?: MonsoonImageOmission;
}

export interface MonsoonSession {
  id: string;
  branchedFromSessionId?: string;
  agentId: string;
  agentName: string;
  title: string;
  titleManual?: boolean;
  titleState?: 'pending' | 'attempted' | 'generated';
  messages: MonsoonMessage[];
  /** Explicit human deletions survive replay of an uncommitted turn journal. */
  deletedMessageIds?: string[];
  model: string;
  collaborationMode?: MonsoonCollaborationMode;
  collaborationRevision?: number;
  systemPrompt: string;
  masterPrompt?: string;
  rolePrompt?: string;
  lastReadAt?: string;
  tier?: MonsoonSessionTier;
  lastOpenedAt?: string;
  settingsUpdatedAt?: string;
  organizationRevision?: number;
  tokenUsage?: MonsoonTokenUsage;
  modelUsage?: ModelUsageProgress;
  createdAt: string;
  updatedAt: string;
  unreadCount?: number;
  revision: number;
  messageRevision: number;
  historyRevision?: number;
  incarnation?: string;
}

export type SessionWriteMode = 'content' | 'rename' | 'read';

export function parseMonsoonSession(
  value: unknown,
  expected?: { agentId?: string; sessionId?: string },
): MonsoonSession {
  if (!record(value)) throw new Error('会话数据无效');
  const session: MonsoonSession = {
    id: identifier(value.id, 'sessionId'),
    agentId: identifier(value.agentId, 'agentId'),
    agentName: text(value.agentName, 'agentName', 200, true),
    title: text(value.title, 'title', 500),
    messages: messages(value.messages),
    model: text(value.model, 'model', 500, true),
    systemPrompt: text(value.systemPrompt, 'systemPrompt', 200_000, true),
    createdAt: timestamp(value.createdAt, 'createdAt'),
    updatedAt: timestamp(value.updatedAt, 'updatedAt'),
    revision: revision(value.revision),
    messageRevision: revision(value.messageRevision),
  };
  optionalFields(value, session);
  if (expected?.agentId && session.agentId !== expected.agentId) throw new Error('会话归属不一致');
  if (expected?.sessionId && session.id !== expected.sessionId) throw new Error('会话标识不一致');
  return session;
}

export function sessionUnread(session: MonsoonSession): number {
  const lastAssistant = findLast(session.messages, message => message.role === 'assistant');
  if (lastAssistant < 0 || !session.lastReadAt) return 0;
  const lastRead = findLast(session.messages, message => message.timestamp <= session.lastReadAt!);
  return lastAssistant > lastRead ? session.messages.length - lastRead - 1 : 0;
}

function findLast(values: MonsoonMessage[], predicate: (value: MonsoonMessage) => boolean): number {
  for (let index = values.length - 1; index >= 0; index--) {
    if (predicate(values[index]!)) return index;
  }
  return -1;
}

function optionalFields(value: Record<string, unknown>, session: MonsoonSession): void {
  if (value.branchedFromSessionId !== undefined) session.branchedFromSessionId = identifier(value.branchedFromSessionId, 'branchedFromSessionId');
  if (value.tier !== undefined && !isMonsoonSessionTier(value.tier)) throw new Error('会话层级无效');
  session.tier = value.tier ?? 'unassigned';
  session.organizationRevision = revision(value.organizationRevision);
  if (value.lastOpenedAt !== undefined) session.lastOpenedAt = timestamp(value.lastOpenedAt, 'lastOpenedAt');
  if (value.settingsUpdatedAt !== undefined) session.settingsUpdatedAt = timestamp(value.settingsUpdatedAt, 'settingsUpdatedAt');
  if (value.collaborationMode !== undefined) {
    if (!isMonsoonCollaborationMode(value.collaborationMode)) throw new Error('季风协作模式无效');
    session.collaborationMode = value.collaborationMode;
  }
  if (value.collaborationRevision !== undefined) session.collaborationRevision = revision(value.collaborationRevision);
  if (value.deletedMessageIds !== undefined) {
    if (!Array.isArray(value.deletedMessageIds)) throw new Error('已删除消息标识无效');
    session.deletedMessageIds = [...new Set(value.deletedMessageIds.map(id => identifier(id, 'deletedMessageId')))];
  }
  if (value.historyRevision !== undefined) session.historyRevision = revision(value.historyRevision);
  if (value.incarnation !== undefined) session.incarnation = text(value.incarnation, 'incarnation', 100);
  if (typeof value.titleManual === 'boolean') session.titleManual = value.titleManual;
  if (['pending', 'attempted', 'generated'].includes(String(value.titleState))) {
    session.titleState = value.titleState as MonsoonSession['titleState'];
  }
  for (const field of ['masterPrompt', 'rolePrompt', 'lastReadAt'] as const) {
    if (typeof value[field] === 'string') session[field] = value[field];
  }
  if (value.tokenUsage !== undefined) session.tokenUsage = tokenUsage(value.tokenUsage);
  if (value.modelUsage !== undefined) session.modelUsage = parseModelUsageProgress(value.modelUsage);
  if (Number.isInteger(value.unreadCount) && Number(value.unreadCount) >= 0) {
    session.unreadCount = Number(value.unreadCount);
  }
}

export function sessionSourceVersion(session: MonsoonSession): string {
  return `${session.incarnation ?? session.createdAt}:${session.historyRevision ?? 0}`;
}

function messages(value: unknown): MonsoonMessage[] {
  if (!Array.isArray(value)) throw new Error('会话消息无效');
  return value.map((item, index) => {
    if (!record(item) || !['user', 'assistant', 'system'].includes(String(item.role))) {
      throw new Error(`会话消息无效：${index}`);
    }
    if (item.type === 'compact-marker' && item.execution !== undefined) validateExecution(item.execution);
    if (item.type === 'compact-marker' && item.committedRevision !== undefined
      && (!Number.isSafeInteger(item.committedRevision) || Number(item.committedRevision) < 1)) {
      throw new Error('压缩提交版本无效');
    }
    if (item.imageOmission !== undefined) validateImageOmission(item.imageOmission);
    return {
      ...structuredClone(item), id: text(item.id, 'message.id', 200),
      role: item.role as MonsoonMessage['role'],
      content: text(item.content, 'message.content', 2_000_000, true),
      timestamp: timestamp(item.timestamp, 'message.timestamp'),
    };
  });
}

function validateImageOmission(value: unknown): void {
  if (!record(value) || typeof value.included !== 'number' || !Number.isInteger(value.included)
    || value.included < 0 || typeof value.omitted !== 'number' || !Number.isInteger(value.omitted)
    || value.omitted < 1 || value.omitted + value.included > MAX_MESSAGE_IMAGES) throw new Error('图片省略记录无效');
  if (value.sourceMessageId !== undefined) text(value.sourceMessageId, 'sourceMessageId', 200);
}

function validateExecution(value: unknown): void {
  if (!record(value)) throw new Error('压缩执行位置无效');
  text(value.assistantId, 'execution.assistantId', 200);
  for (const field of ['toolOffset', 'textOffset', 'reasoningOffset', 'eventOffset'] as const) {
    if (field !== 'toolOffset' && value[field] === undefined) continue;
    if (!Number.isSafeInteger(value[field]) || Number(value[field]) < 0) throw new Error('压缩执行位置无效');
  }
}

function tokenUsage(value: unknown): MonsoonTokenUsage {
  if (!record(value)) throw new Error('tokenUsage 无效');
  const fields = ['promptTokens', 'completionTokens', 'totalTokens'] as const;
  const result = {} as MonsoonTokenUsage;
  for (const field of fields) {
    const count = Number(value[field]);
    if (!Number.isFinite(count) || count < 0) throw new Error('tokenUsage 无效');
    result[field] = count;
  }
  return result;
}

function identifier(value: unknown, name: string): string {
  const result = text(value, name, 160);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/.test(result)) throw new Error(`${name} 无效`);
  return result;
}

function timestamp(value: unknown, name: string): string {
  const result = text(value, name, 40);
  if (!Number.isFinite(Date.parse(result))) throw new Error(`${name} 无效`);
  return result;
}

/** New branch targets become filenames on all supported desktops. */
export function isMonsoonBranchTargetId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,159}$/.test(value)
    && !value.endsWith('.') && !/\.taskboard$/i.test(value)
    && !/^(con|prn|aux|nul|(?:com|lpt)[1-9])(?:\.|$)/i.test(value);
}

function revision(value: unknown): number {
  if (value === undefined) return 0;
  if (!Number.isInteger(value) || Number(value) < 0) throw new Error('revision 无效');
  return Number(value);
}

function text(value: unknown, name: string, max: number, empty = false): string {
  if (typeof value !== 'string' || (!empty && !value.length) || value.length > max) {
    throw new Error(`${name} 无效`);
  }
  return value;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
