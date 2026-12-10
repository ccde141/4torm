import assert from 'node:assert/strict';
import test from 'node:test';
import type { CollaborationProbeItem } from '../../../api/collaboration';
import { resolveMessage } from '../../../i18n/locale';
import { tradewindOverviewZh, tradewindOverviewEn } from '../../../i18n/tradewind-overview-messages';
import { coordinatorActivity, projectWorkflowActivity, traceCandidate } from './overview-model';
import type { CoordinatorCall } from './overview-client';

test('overview only treats a waiting approval or meeting on an active workflow as requiring a person', () => {
  const facts: CollaborationProbeItem[] = [
    { operationId: 'wf:live', title: 'workflow', status: 'waiting' },
    { operationId: 'wf:old', title: 'old', status: 'crashed' },
    { operationId: 'node:wf:live:gate', parentOperationId: 'wf:live', title: 'Gate', status: 'waiting', phase: 'human-gate' },
    { operationId: 'node:wf:live:meeting', parentOperationId: 'wf:live', title: 'Room', status: 'waiting', phase: 'meeting-user-turn' },
    { operationId: 'node:wf:live:tool', parentOperationId: 'wf:live', title: 'Tool', status: 'waiting', phase: 'agent' },
    { operationId: 'node:wf:old:gate', parentOperationId: 'wf:old', title: 'Old', status: 'waiting', phase: 'human-gate' },
  ];
  const model = projectWorkflowActivity(facts, [{
    workflowId: 'wf:live', name: 'Launch', nodeCount: 4, revision: 'r1', updatedAt: '',
  }]);
  assert.deepEqual(model.live.map(item => item.workflowName), ['Launch']);
  assert.deepEqual(model.attention.map(item => [item.nodeId, item.kind, item.workflowId]),
    [['gate', 'gate', 'wf:live'], ['meeting', 'meeting', 'wf:live']]);
});

test('coordinator highlights confirmed work and prefers a live trace over a recent delivery', () => {
  const records: CoordinatorCall[] = [
    { id: 'delivered', state: 'delivery', objective: 'released', updatedAt: '' },
    { id: 'waiting', state: 'question', objective: 'approve', updatedAt: '' },
    { id: 'live', state: 'running', objective: 'draft', updatedAt: '' },
  ];
  assert.equal(traceCandidate(records)?.id, 'live');
  assert.equal(coordinatorActivity({ running: 0, pending: 1, delivered: 40 }).tone, 'attention');
  assert.equal(coordinatorActivity({ running: 1, pending: 0, delivered: 40 }).tone, 'working');
});

test('coordinator lights confirmed idle independently of previous deliveries', () => {
  assert.equal(coordinatorActivity({ running: 0, pending: 0, delivered: 0 }).tone, 'ready');
  assert.equal(coordinatorActivity({ running: 0, pending: 0, delivered: 40 }).tone, 'ready');
  assert.deepEqual(coordinatorActivity(), { key: 'tradewind.overview.coordinatorUnconfirmed', tone: 'idle' });
});

test('all overview copy is installed in both locales and fallback names are substituted', () => {
  assert.deepEqual(Object.keys(tradewindOverviewZh), Object.keys(tradewindOverviewEn));
  for (const [locale, dict] of [['zh-CN', tradewindOverviewZh], ['en-US', tradewindOverviewEn]] as const) {
    for (const key of Object.keys(dict) as Array<keyof typeof dict>) assert.equal(resolveMessage(locale, key), dict[key]);
    assert.match(resolveMessage(locale, 'tradewind.overview.modelFallback',
      { configuredModel: 'first', callerModelKey: 'second' }), /first.*second/);
  }
});
