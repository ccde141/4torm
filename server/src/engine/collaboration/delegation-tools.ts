import { frameworkError } from '../shared/framework-error.js';
import { softClipText } from '../../utils/soft-clip.js';
import { START_DELEGATION_TOOL, type AgentDelegationPort } from './agent-gateway.js';
import { isCollaborationFeatureId, type AgentToolDefinition, type CollaborationFeature } from './contracts.js';
import { delegationResourceSchema, readDelegationScope, readFlag, type DelegationAccess } from './delegation-scope.js';
import type { DelegationContextMode, DelegationOwner as Owner } from '../delegation/public.js';

interface RequestIdentity { requestId?: string }
interface WaitReport {
  id: string;
  kind: string;
  text: string;
  revision: number;
  wakeRevision?: number;
  receiptIds: readonly string[];
  handoffId?: string;
  sourceFeature?: string;
  partial?: true;
  sender?: { readonly role: 'coordinator'; readonly agentId: string };
}
interface ToolHandoff {
  handoffId: string;
  source: { feature: string; receiptId: string };
  target: { feature: string; resourceId: string };
  status: string;
  receiptId?: string;
  startRejectionCode?: string;
}
interface ToolRecord {
  id: string;
  feature: string;
  status: string;
  revision: number;
  acknowledgedRevision?: number;
  objective?: string;
  access?: DelegationAccess;
  resourceId?: string;
  selectedResourceId?: string;
  reports: readonly WaitReport[];
  handoffs?: readonly ToolHandoff[];
}
interface WaitResult {
  record: ToolRecord;
  wake: boolean;
  timedOut: boolean;
}
type ToolService = {
  create(owner: Owner, input: RequestIdentity & { feature: string; objective: string; access: DelegationAccess;
    resourceId?: string; actions: readonly string[]; allowAdminister?: true; initiator?: Owner }): Promise<ToolRecord>;
  instruct(owner: Owner, id: string, input: RequestIdentity & { text: string; contextMode?: DelegationContextMode;
    allowExecution?: boolean; allowAdminister?: boolean }): Promise<ToolRecord>;
  inspect(owner: Owner, id: string): Promise<ToolRecord>;
  list(owner: Owner): Promise<ToolRecord[]>;
  wait(owner: Owner, id: string, input: { afterRevision: number; timeoutMs?: number; signal?: AbortSignal }): Promise<WaitResult>;
  pause(owner: Owner, id: string): Promise<ToolRecord>;
  resume(owner: Owner, id: string): Promise<ToolRecord>;
  accept(owner: Owner, id: string): Promise<ToolRecord>;
};

interface DelegationToolsOptions {
  features: readonly CollaborationFeature[];
  availability: AgentDelegationPort['availability'];
  coordinatorActions?: AgentDelegationPort['coordinatorActions'];
  coordinatorResource?: AgentDelegationPort['coordinatorResource'];
  coordinatorOrganization?: AgentDelegationPort['coordinatorOrganization'];
  monsoonQueries?: AgentDelegationPort['monsoonQueries'];
  monsoonQueryGuard?: AgentDelegationPort['monsoonQueryGuard'];
  service: ToolService;
  readReceipt?(owner: Owner, delegationId: string, receiptId: string): Promise<unknown>;
  prepareArtifact?(owner: Owner, delegationId: string, revision: string): Promise<unknown>;
  handoff?(owner: Owner, input: { delegationId: string; handoffId: string; receiptId: string;
    targetFeature: CollaborationFeature; targetResourceId: string }, signal?: AbortSignal): Promise<unknown>;
}

const ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/;
const id = { type: 'string', pattern: ID.source };
const text = { type: 'string', minLength: 1, maxLength: 20_000 };
const revision = { type: 'integer', minimum: 0 };
const wait = { type: 'integer', minimum: 1, maximum: 60_000 };
const ref = { delegationId: id };
const READ_RECEIPT_TOOL = 'read_delegation_receipt';
const PREPARE_ARTIFACT_TOOL = 'prepare_delegation_artifact';
const HANDOFF_TOOL = 'handoff_delegation';
const artifactInput = { ...ref, revision: { anyOf: [id, revision] } };
const handoffInput = { ...ref, handoffId: id, receiptId: id, targetFeature: { type: 'string' }, targetResourceId: id };

const tools = [
  define(START_DELEGATION_TOOL, '把目标、材料、限制和验收条件交给目标功能区。inspect 仅检查，configure 修改已知资源，organize 允许承接方选择资源并组织推进。配置和组织委托获授权执行时填 allowExecution: true，获授权管理操作时填 allowAdminister: true。未绑定资源的组织委托获授权新建时填 allowCreate: true。沿用 requestId 核对同一交办。',
    { feature: { type: 'string' }, objective: text, access: { type: 'string', enum: ['inspect', 'configure', 'organize'] },
      resourceId: delegationResourceSchema, allowExecution: { type: 'boolean' }, allowCreate: { type: 'boolean' },
      allowAdminister: { type: 'boolean' }, requestId: id }, ['feature', 'objective', 'access']),
  define('instruct_delegation', '沿原委托追加或变更指令。明确获得对应授权时可追加 allowExecution 或 allowAdminister。contextMode 可保留过程（keep）、压缩旧过程（refresh）或仅保留目标、权限、资源及回执（clear）。',
    { ...ref, text, requestId: id, allowExecution: { type: 'boolean' }, allowAdminister: { type: 'boolean' },
      contextMode: { type: 'string', enum: ['keep', 'refresh', 'clear'] } }, ['delegationId', 'text']),
  define('inspect_delegation', '查询当前范围内一项委托的目标摘要、近期汇报和实际状态。', ref),
  define('list_delegations', '分页查看当前范围内负责接收的委托，使用 nextOffset 继续。', { offset: revision }, []),
  define('wait_delegation', '按已处理版本等待同一委托。问题、交付和失败会唤醒，信息汇报只更新记录。',
    { ...ref, afterRevision: revision, timeoutMs: wait }, ['delegationId', 'afterRevision']),
  define('pause_delegation', '暂停该委托的后续执行。已经发出的操作仍按真实结果结算。', ref),
  define('resume_delegation', '恢复暂停的委托并继续处理尚待接续的内容。', ref),
  define('accept_delegation', '核对交付后确认验收并收尾该委托。仅在确实验收后使用。', ref),
];

export function createAgentDelegationPort(options: DelegationToolsOptions): AgentDelegationPort {
  const { service, readReceipt, prepareArtifact, handoff } = options;
  const features = [...new Set(options.features)];
  const port: AgentDelegationPort & Required<Pick<AgentDelegationPort, 'invokeFor'>> = {
    features, availability: options.availability,
    coordinatorActions: options.coordinatorActions,
    coordinatorResource: options.coordinatorResource,
    coordinatorOrganization: options.coordinatorOrganization,
    monsoonQueries: options.monsoonQueries,
    monsoonQueryGuard: options.monsoonQueryGuard,
    tools: [
      ...tools,
      ...(readReceipt ? [define(READ_RECEIPT_TOOL, '按委托句柄读取框架核验并签发的回执。', { ...ref, receiptId: id })] : []),
      ...(prepareArtifact ? [define(PREPARE_ARTIFACT_TOOL, '为本委托的指定来源版本生成经框架核验的交接产物回执。', artifactInput)] : []),
      ...(handoff ? [define(HANDOFF_TOOL, '把已核验的产物回执交给获授权的目标区资源。返回 startRejectionCode 表示目标未启动，解决原因后用原 handoffId 和 receiptId 重试。结果待核验时用原 handoffId 查询，勿重新提交。', handoffInput)] : []),
    ],
    async invoke(name, value, identity, grant) {
      if (identity.role !== 'monsoon' || !identity.sessionId) throw frameworkError({
        code: 'DELEGATION_OWNER_UNAVAILABLE', kind: 'permission', message: '委托工具需要来源季风会话',
        source: 'collaboration.delegation-tools', retryable: false,
      });
      return port.invokeFor(name, value, { agentId: identity.agentId, sessionId: identity.sessionId }, identity.signal, grant);
    },
    async invokeFor(name, value, owner, signal, grant, recipient) {
      signal?.throwIfAborted();
      if (name === START_DELEGATION_TOOL) {
        const input = parse(value, ['feature', 'objective', 'access', 'resourceId', 'allowExecution', 'allowCreate', 'allowAdminister', 'requestId']);
        const feature = identifier(input.feature);
        if (!features.includes(feature)) throw invalid();
        const scope = readDelegationScope(input);
        if (grant?.feature !== feature || grant.scope.access !== scope.access || grant.scope.resourceId !== scope.resourceId
          || !grant.actions.length) throw frameworkError({ code: 'DELEGATION_TOOL_UNAVAILABLE', kind: 'permission',
          message: '当前参与方无法调用此委托工具', source: 'collaboration.delegation-tools', retryable: false });
        return summarize(await service.create(recipient ?? owner, { feature, objective: content(input.objective), ...scope,
          actions: [...grant.actions], ...(grant.allowAdminister ? { allowAdminister: true } : {}),
          ...requestKey(input), ...(recipient ? { initiator: owner } : {}) }));
      }
      if (name === 'list_delegations') {
        const input = parse(value, ['offset']);
        const offset = input.offset === undefined ? 0 : integer(input.offset);
        const records = await service.list(owner);
        const end = offset + 8;
        return { items: records.slice(offset, end).map(summarize), ...(end < records.length ? { nextOffset: end } : {}) };
      }
      if (name === 'instruct_delegation') {
        const input = parse(value, ['delegationId', 'text', 'requestId', 'contextMode', 'allowExecution', 'allowAdminister']);
        const contextMode = input.contextMode;
        if (contextMode !== undefined && contextMode !== 'keep' && contextMode !== 'refresh' && contextMode !== 'clear') throw invalid();
        return summarize(await service.instruct(owner, identifier(input.delegationId), {
          text: content(input.text), contextMode, ...requestKey(input),
          ...(readFlag(input.allowExecution, 'allowExecution') && { allowExecution: true }),
          ...(readFlag(input.allowAdminister, 'allowAdminister') && { allowAdminister: true }),
        }));
      }
      if (name === 'wait_delegation') {
        const input = parse(value, ['delegationId', 'afterRevision', 'timeoutMs']);
        const timeoutMs = input.timeoutMs === undefined ? undefined : integer(input.timeoutMs, 1, 60_000);
        const afterRevision = integer(input.afterRevision);
        const result = await service.wait(owner, identifier(input.delegationId), {
          afterRevision, timeoutMs, signal,
        });
        return projectWaitResult(result, afterRevision);
      }
      if (name === READ_RECEIPT_TOOL && readReceipt) {
        const input = parse(value, ['delegationId', 'receiptId']);
        const delegationId = identifier(input.delegationId);
        await service.inspect(owner, delegationId);
        return readReceipt(owner, delegationId, identifier(input.receiptId));
      }
      if (name === PREPARE_ARTIFACT_TOOL && prepareArtifact) {
        const input = parse(value, Object.keys(artifactInput));
        const delegationId = identifier(input.delegationId);
        const revision = typeof input.revision === 'number' ? String(integer(input.revision)) : identifier(input.revision);
        await service.inspect(owner, delegationId);
        signal?.throwIfAborted();
        return prepareArtifact(owner, delegationId, revision);
      }
      if (name === HANDOFF_TOOL && handoff) {
        const input = parse(value, Object.keys(handoffInput));
        const delegationId = identifier(input.delegationId);
        const { targetFeature } = input;
        if (!isCollaborationFeatureId(targetFeature)) throw invalid();
        const handoffId = identifier(input.handoffId);
        const receiptId = identifier(input.receiptId);
        const targetResourceId = identifier(input.targetResourceId);
        await service.inspect(owner, delegationId);
        signal?.throwIfAborted();
        return handoff(owner, { delegationId, handoffId, receiptId, targetFeature, targetResourceId }, signal);
      }
      const delegationId = identifier(parse(value, ['delegationId']).delegationId);
      switch (name) {
        case 'inspect_delegation': return inspect(await service.inspect(owner, delegationId));
        case 'pause_delegation': return summarize(await service.pause(owner, delegationId));
        case 'resume_delegation': return summarize(await service.resume(owner, delegationId));
        case 'accept_delegation': return summarize(await service.accept(owner, delegationId));
        default: throw invalid();
      }
    },
  };
  return port;
}

function projectWaitResult({ record, wake, timedOut }: WaitResult, afterRevision: number) {
  const { id, feature, status, revision } = record;
  const threshold = Math.max(afterRevision, record.acknowledgedRevision ?? 0);
  const reports = status === 'paused' ? [] : record.reports.filter(report => (report.wakeRevision ?? 0) > threshold);
  const result = { record: { id, feature, status, revision, reports: [] as WaitReport[] }, wake, timedOut, truncated: false };
  for (const report of reports) {
    const projected = projectReport(report);
    result.record.reports.push(projected);
    // The text-tool loop clips oversized strings, including JSON. Keep complete report identities within that budget.
    if (JSON.stringify(result).length > 5_900) {
      result.record.reports.pop();
      result.truncated = true;
      break;
    }
    result.truncated ||= projected.partial === true;
  }
  return result;
}

function summarize({ id, feature, status, revision, objective, access, resourceId, selectedResourceId }: ToolRecord) {
  resourceId ??= selectedResourceId;
  return { id, feature, status, revision, ...(objective ? { objective: softClipText(objective, 180) } : {}),
    ...(access ? { access } : {}), ...(resourceId ? { resourceId } : {}) };
}

function inspect(record: ToolRecord) {
  const summaries = record.reports.slice(-4).map(projectReport);
  const handoffs = record.handoffs ?? [];
  return { ...summarize(record), reports: summaries, reportCount: record.reports.length,
    ...(handoffs.length ? { handoffCount: handoffs.length, handoffs: handoffs.slice(-5).map(handoff => ({
      handoffId: handoff.handoffId, sourceFeature: handoff.source.feature, sourceReceiptId: handoff.source.receiptId,
      targetFeature: handoff.target.feature, targetResourceId: handoff.target.resourceId,
      status: handoff.status, receiptId: handoff.receiptId,
      ...(handoff.startRejectionCode ? { startRejectionCode: handoff.startRejectionCode } : {}),
    })) } : {}) };
}

function projectReport(report: WaitReport): WaitReport {
  const text = softClipText(report.text, 750);
  const { id, kind, revision, wakeRevision, sender, handoffId, sourceFeature } = report;
  return { id, kind, text, revision, wakeRevision, sender, handoffId, sourceFeature, receiptIds: report.receiptIds.slice(0, 8),
    ...(text !== report.text || report.receiptIds.length > 8 ? { partial: true } : {}) };
}

function define(name: string, description: string, properties: Record<string, unknown>,
  required = Object.keys(properties)): AgentToolDefinition {
  return { name, description, managedBy: 'delegation', parameters: { type: 'object', additionalProperties: false, properties, required } };
}

function parse(input: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || Object.keys(input).some(key => !keys.includes(key))) throw invalid();
  return input as Record<string, unknown>;
}

function identifier(input: unknown): string {
  if (typeof input !== 'string' || !ID.test(input)) throw invalid();
  return input;
}

function content(input: unknown): string {
  if (typeof input !== 'string' || !input.trim() || input.length > text.maxLength) throw invalid();
  return input;
}

function requestKey(input: Record<string, unknown>): RequestIdentity {
  return input.requestId === undefined ? {} : { requestId: identifier(input.requestId) };
}

function integer(input: unknown, minimum = 0, max = Number.MAX_SAFE_INTEGER): number {
  const value = typeof input === 'string' && /^\d+$/.test(input) ? Number(input) : input;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > max) throw invalid();
  return value;
}

function invalid() {
  return frameworkError({ code: 'DELEGATION_TOOL_INPUT_INVALID', kind: 'validation',
    message: '委托工具参数无效', source: 'collaboration.delegation-tools', retryable: false });
}
