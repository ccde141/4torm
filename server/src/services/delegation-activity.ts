import { createHash } from 'node:crypto';
import {
  isSessionDelegationOwner, type DelegationEngine, type DelegationNotice, type DelegationOwner, type DelegationRecord,
} from '../engine/delegation/public.js';
import {
  isSessionActivity, type ScopedCollaborationActivityEvent, type ScopedCollaborationActivityParticipant,
} from '../engine/collaboration/activity-contract.js';
import type { CollaborationActivitySource } from '../engine/collaboration/activity.js';
import type { InheritedDelegation } from '../shared/monsoon-branch-history.js';

export function snapshotDelegationHistory(record: DelegationRecord, titles: ReadonlyMap<string, string>): InheritedDelegation {
  const { id, feature, objective, status, revision, createdAt, updatedAt, commands, reports, events,
    toolResults, handoffs, acceptance } = record;
  return { id, feature, objective, status, revision, createdAt, updatedAt, commands, reports, events, toolResults, handoffs,
    acceptance, activity: projectActivity(record, titles, false).filter(isSessionActivity) };
}

export function createDelegationActivitySource(
  engine: Pick<DelegationEngine, 'list' | 'subscribe' | 'listObserved' | 'subscribeObserved'>,
  titles: ReadonlyMap<string, string>,
): CollaborationActivitySource {
  async function list(owner: DelegationOwner, includeHandoffs: boolean): Promise<ScopedCollaborationActivityEvent[]> {
    const records = includeHandoffs ? await engine.listObserved(owner) : await engine.list(owner);
    return records.flatMap(record => projectActivity(record, titles, includeHandoffs));
  }
  function subscribe(owner: DelegationOwner, changed: () => void, includeHandoffs: boolean): () => void {
    function notify({ record, report }: DelegationNotice) {
      if (record.revision === 1 || report || record.acceptance?.revision === record.revision
        || (includeHandoffs && record.handoffs.some(handoff => handoff.revision === record.revision))) changed();
    }
    return includeHandoffs ? engine.subscribeObserved(owner, notify) : engine.subscribe(owner, notify);
  }
  return {
    async list({ feature, ...owner }) {
      return feature === 'monsoon' ? (await list(owner, false)).filter(isSessionActivity) : [];
    },
    subscribe({ feature, ...owner }, changed) {
      return feature === 'monsoon' ? subscribe(owner, changed, false) : () => {};
    },
    listByScope: scope => list(scope, true),
    subscribeByScope: (scope, changed) => subscribe(scope, changed, true),
  };
}

function projectActivity(record: DelegationRecord, titles: ReadonlyMap<string, string>, includeHandoffs: boolean): ScopedCollaborationActivityEvent[] {
  const collaborationId = record.id;
  const area = (feature: string, role: ScopedCollaborationActivityParticipant['role']): ScopedCollaborationActivityParticipant => (
    { feature, title: titles.get(feature) ?? feature, role }
  );
  const participant = (owner: DelegationOwner): ScopedCollaborationActivityParticipant => {
    if (isSessionDelegationOwner(owner)) return { feature: 'monsoon', title: '季风', role: 'agent' };
    return area(owner.feature, owner.actor.type === 'system' ? 'framework' : owner.actor.type);
  };
  const initiator = participant(record.initiator ?? record.owner);
  const recipient = participant(record.owner);
  const coordinator = area(record.feature, 'coordinator');
  const events: ScopedCollaborationActivityEvent[] = [{
    id: `${collaborationId}:dispatched`, collaborationId, timestamp: record.createdAt, sequence: 1,
    stage: 'dispatched', source: initiator, target: coordinator,
  }];
  for (const report of record.reports) {
    const role = report.sender?.role === 'coordinator' ? 'coordinator' : 'framework';
    events.push({
      id: `${collaborationId}:report:${report.id}`, collaborationId, timestamp: report.createdAt, sequence: report.revision,
      stage: report.kind === 'information' ? 'progress' : report.kind,
      source: area(report.sourceFeature ?? record.feature, role), target: recipient,
      ...(report.receiptIds.length > 0 ? { receiptCount: report.receiptIds.length } : {}),
    });
  }
  if (includeHandoffs) {
    for (const { handoffId, status, operation, source, target, updatedAt, revision } of record.handoffs) {
      const key = createHash('sha256').update(handoffId).digest('hex');
      events.push({
        id: `${collaborationId}:handoff:${key}`, collaborationId, timestamp: updatedAt, sequence: revision,
        stage: 'handoff', source: area(source.feature, 'framework'), target: area(target.feature, 'framework'),
        handoff: { id: handoffId, status,
          ...(operation ? { operation: { operationId: operation.operationId, runId: operation.runId } } : {}) },
      });
    }
  }
  if (record.acceptance) events.push({
    id: `${collaborationId}:accepted`, collaborationId,
    timestamp: record.acceptance.timestamp, sequence: record.acceptance.revision,
    stage: 'accepted', source: recipient, target: coordinator,
  });
  return events.filter(event => Number.isFinite(Date.parse(event.timestamp)));
}
