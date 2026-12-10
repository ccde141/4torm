import { appendReport, conflict, requiredText, step } from './state.js';
import { delegationError, type StoredDelegation } from './store.js';
import type {
  DelegationHandoff, DelegationHandoffFinish, DelegationHandoffInput, DelegationHandoffOperation, DelegationRecord,
} from './types.js';

const interrupted = '交接预留后服务退出，目标是否已启动待核验。请查找原运行，勿重新提交。';

function optionalText(value: string | undefined, field: string) {
  return value === undefined ? undefined : requiredText(value, field);
}

export function normalizeHandoff(input: DelegationHandoffInput): DelegationHandoffInput {
  const source = {
    feature: requiredText(input.source?.feature, 'source.feature'),
    receiptId: requiredText(input.source?.receiptId, 'source.receiptId'),
    artifactId: optionalText(input.source?.artifactId, 'source.artifactId'),
    revision: requiredText(input.source?.revision, 'source.revision'),
  };
  const target = {
    feature: requiredText(input.target?.feature, 'target.feature'),
    resourceId: requiredText(input.target?.resourceId, 'target.resourceId'),
  };
  if (source.feature === target.feature) {
    throw delegationError('DELEGATION_INVALID_HANDOFF', 'validation', '交接的来源和目标须为不同功能区');
  }
  return { handoffId: requiredText(input.handoffId, 'handoffId'), source, target };
}

export function normalizeOperation(input: DelegationHandoffOperation): DelegationHandoffOperation {
  return {
    operationId: requiredText(input.operationId, 'operationId'),
    runId: requiredText(input.runId, 'runId'),
  };
}

export function normalizeHandoffFinish(input: DelegationHandoffFinish): DelegationHandoffFinish {
  if (!['completed', 'failed', 'unconfirmed'].includes(input.status)) {
    throw delegationError('DELEGATION_INVALID_HANDOFF', 'validation', '交接结果状态无效');
  }
  return { status: input.status, receiptId: optionalText(input.receiptId, 'receiptId'), message: optionalText(input.message, 'message'),
    startRejectionCode: optionalText(input.startRejectionCode, 'startRejectionCode') };
}

function handoffRouteKey({ source, target }: DelegationHandoffInput) {
  return JSON.stringify([source.feature, source.artifactId, source.artifactId ? null : source.receiptId,
    source.revision, target.feature, target.resourceId]);
}

export function findHandoff(record: DelegationRecord, handoffId: string) {
  const handoff = record.handoffs.find(entry => entry.handoffId === handoffId);
  if (!handoff) throw delegationError('DELEGATION_HANDOFF_NOT_FOUND', 'not_found', '找不到委托交接');
  return handoff;
}

function updateHandoff(record: StoredDelegation, handoff: DelegationHandoff, patch: Partial<DelegationHandoff>) {
  const updated = { ...handoff, ...patch, revision: record.revision + 1, updatedAt: new Date().toISOString() };
  const handoffs = record.handoffs.map(item => item === handoff ? updated : item);
  return step(record, { handoffs });
}

export function reserveHandoff(record: StoredDelegation, input: DelegationHandoffInput, rejectedRevision?: number) {
  const key = handoffRouteKey(input);
  const existing = record.handoffs.find(item => item.handoffId === input.handoffId);
  if (existing) {
    if (handoffRouteKey(existing) !== key || existing.source.receiptId !== input.source.receiptId) {
      throw conflict('该交接标识已绑定到不同来源或目标');
    }
    if (!existing.startRejectionCode || existing.revision !== rejectedRevision) return record;
    if (record.status !== 'delivery') throw conflict('来源委托须已交付后才能重试跨区交接');
    return updateHandoff(record, existing, { status: 'reserved', startRejectionCode: undefined, message: undefined });
  }
  if (record.status !== 'delivery') throw conflict('来源委托须已交付后才能发起跨区交接');
  const previous = record.handoffs.find(item => (item.status !== 'failed' || item.startRejectionCode) && handoffRouteKey(item) === key);
  if (previous) throw conflict(`此交接已存在，请沿原标识 ${previous.handoffId} 核验`);
  const now = new Date().toISOString();
  return step(record, {
    handoffs: [...record.handoffs, { ...input, status: 'reserved', revision: record.revision + 1, createdAt: now, updatedAt: now }],
  });
}

export function recordHandoffOperation(record: StoredDelegation, handoffId: string, operation: DelegationHandoffOperation) {
  const handoff = findHandoff(record, handoffId);
  if (handoff.operation) {
    if (handoff.operation.operationId !== operation.operationId || handoff.operation.runId !== operation.runId) {
      throw conflict('交接已关联另一目标运行');
    }
    return handoff.status === 'unconfirmed'
      ? updateHandoff(record, handoff, { status: 'running', receiptId: undefined, message: undefined })
      : record;
  }
  if (handoff.status !== 'reserved' && handoff.status !== 'unconfirmed') throw conflict('此交接已结算');
  if (record.handoffs.some(item => item.target.feature === handoff.target.feature
    && item.operation?.operationId === operation.operationId && item.operation.runId === operation.runId)) {
    throw conflict('目标运行已经关联到本委托的另一交接');
  }
  return updateHandoff(record, handoff, { status: 'running', operation, receiptId: undefined, message: undefined });
}

export function finishHandoff(record: StoredDelegation, handoffId: string, finish: DelegationHandoffFinish) {
  const handoff = findHandoff(record, handoffId);
  if (handoff.status === finish.status && handoff.receiptId === finish.receiptId && handoff.message === finish.message
    && handoff.startRejectionCode === finish.startRejectionCode) return record;
  if (handoff.status === 'completed' || handoff.status === 'failed') throw conflict('此交接的结算结果已固定');
  if (finish.startRejectionCode && (handoff.status !== 'reserved' || finish.status !== 'failed'
    || handoff.operation || finish.receiptId || !finish.message)) throw conflict('只有启动前明确拒绝的交接才能沿原标识重试');
  if ((finish.status === 'completed' && !handoff.operation)
    || (finish.status !== 'unconfirmed' && handoff.operation && !finish.receiptId)
    || (finish.receiptId && !handoff.operation)) throw conflict('交接结算需要已关联的目标运行和经核验回执');
  const next = updateHandoff(record, handoff, finish);
  if (handoff.status === finish.status) return next;
  const text = finish.message ?? (finish.status === 'completed'
    ? '跨功能区交接的目标运行已完成，可核验接收方回执。'
    : finish.status === 'failed' ? '跨功能区交接的目标运行失败。' : '跨功能区交接是否生效待核验，请沿原交接核对。');
  return appendReport(next, {
    kind: finish.status === 'completed' ? 'delivery' : 'failure',
    text, receiptIds: finish.receiptId ? [finish.receiptId] : [],
    handoffId, sourceFeature: handoff.target.feature,
  }, true);
}

export function recoverHandoffs(record: StoredDelegation) {
  let updated = record;
  for (const handoff of record.handoffs) {
    if (handoff.status === 'reserved') {
      updated = finishHandoff(updated, handoff.handoffId, { status: 'unconfirmed', message: interrupted });
    }
  }
  return updated;
}

export function handoffsBlockAcceptance(record: StoredDelegation) {
  const outcomeByRoute = new Map<string, DelegationHandoff['status']>();
  for (const handoff of record.handoffs) outcomeByRoute.set(handoffRouteKey(handoff), handoff.status);
  return [...outcomeByRoute.values()].some(status => status !== 'completed');
}
