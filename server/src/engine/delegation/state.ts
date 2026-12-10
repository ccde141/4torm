import { randomUUID } from 'node:crypto';
import { delegationError, type StoredDelegation } from './store.js';
import { delegationReportKinds, isDelegationOwner, isSessionDelegationOwner, type DelegationOwner, type DelegationRecord,
  type DelegationReport, type DelegationReportInput, type DelegationScope } from './types.js';

export function conflict(message: string) {
  return delegationError('DELEGATION_CONFLICT', 'conflict', message);
}

export function requiredText(value: string, name: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw delegationError('DELEGATION_INVALID_INPUT', 'validation', `委托缺少有效的 ${name}`);
  }
  return value;
}

export function optionalRequestId(value: string | undefined) {
  return value === undefined ? undefined : requiredText(value, 'requestId');
}

export function normalizeScope({ access, resourceId, actions, allowAdminister }: DelegationScope): DelegationScope {
  if ((access !== undefined && access !== 'inspect' && access !== 'configure' && access !== 'organize')
    || (access === 'configure' && resourceId === undefined)
    || (actions !== undefined && !Array.isArray(actions))
    || (allowAdminister !== undefined && (allowAdminister !== true || (access !== 'configure' && access !== 'organize')))) {
    throw delegationError('DELEGATION_INVALID_SCOPE', 'validation', '委托权限范围无效，配置请求必须指定资源');
  }
  return {
    access,
    resourceId: resourceId === undefined ? undefined : requiredText(resourceId, 'resourceId'),
    actions: actions === undefined ? undefined : [...new Set(actions.map(action => requiredText(action, 'action')))].sort(),
    ...(allowAdminister && { allowAdminister }),
  };
}

export function sameScope(left: DelegationScope, right: DelegationScope) {
  return left.access === right.access && left.resourceId === right.resourceId && left.allowAdminister === right.allowAdminister
    && JSON.stringify(left.actions) === JSON.stringify(right.actions);
}

export function normalizeOwner(owner: DelegationOwner): DelegationOwner {
  if (!isDelegationOwner(owner)) throw delegationError('DELEGATION_INVALID_INPUT', 'validation', '委托参与方身份无效');
  if (isSessionDelegationOwner(owner)) return { agentId: owner.agentId, sessionId: owner.sessionId };
  const { feature, actor: { type, id }, scopeId } = owner;
  return { feature, actor: { type, id }, scopeId };
}

export function ownerKey(owner: DelegationOwner) {
  if (isSessionDelegationOwner(owner)) return JSON.stringify([owner.agentId, owner.sessionId]);
  return JSON.stringify([owner.feature, owner.actor.type, owner.actor.id, owner.scopeId]);
}

export function snapshot({ version: _version, requestId: _requestId, resumeStatus: _resumeStatus,
  initialActions: _initialActions, ...record }: StoredDelegation): DelegationRecord {
  return structuredClone(record);
}

export function step(record: StoredDelegation, patch: Partial<StoredDelegation>): StoredDelegation {
  return { ...record, ...patch, revision: record.revision + 1, updatedAt: new Date().toISOString() };
}

export function entry(record: StoredDelegation, generation = record.generation) {
  return { id: randomUUID(), generation, revision: record.revision + 1, createdAt: new Date().toISOString() };
}

export function normalizeReceipts(receiptIds: readonly string[] = []) {
  if (!Array.isArray(receiptIds)) {
    throw delegationError('DELEGATION_INVALID_INPUT', 'validation', '委托的 receiptIds 必须为数组');
  }
  return [...new Set(receiptIds.map(id => requiredText(id, 'receiptId')))];
}

export function appendReport(record: StoredDelegation,
  input: DelegationReportInput & Pick<DelegationReport, 'handoffId' | 'sourceFeature'>,
  preserveStatus = false,
): StoredDelegation {
  if (!delegationReportKinds.includes(input.kind)) {
    throw delegationError('DELEGATION_INVALID_INPUT', 'validation', '未知的委托汇报类型');
  }
  const reportEntry = entry(record);
  const paused = record.status === 'paused';
  const status = preserveStatus || input.kind === 'information' ? undefined : input.kind === 'failure' ? 'failed' : input.kind;
  const wake = !paused && input.kind !== 'information';
  const report = {
    ...reportEntry,
    kind: input.kind,
    text: requiredText(input.text, 'text'),
    receiptIds: normalizeReceipts(input.receiptIds),
    ...(input.handoffId === undefined ? {} : { handoffId: requiredText(input.handoffId, 'handoffId') }),
    ...(input.sourceFeature === undefined ? {} : { sourceFeature: requiredText(input.sourceFeature, 'sourceFeature') }),
    ...(input.sender ? { sender: { role: 'coordinator' as const, agentId: requiredText(input.sender.agentId, 'sender.agentId') } } : {}),
    ...(wake ? { wakeRevision: reportEntry.revision } : {}),
  };
  return step(record, {
    reports: [...record.reports, report],
    status: paused ? 'paused' : status ?? record.status,
    resumeStatus: paused ? status ?? record.resumeStatus : undefined,
  });
}

export function hasWakeAfter(record: DelegationRecord, revision: number) {
  return record.status !== 'paused' && record.reports.some(report => (report.wakeRevision ?? 0) > revision);
}
