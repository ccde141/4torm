import assert from 'node:assert/strict';
import test from 'node:test';
import type { TeamActivity } from '../../../types';
import { assignmentRow, projectAssignments } from './team-assignments';
import type { TeamDispatchSelection, TeamSnapshot } from './types';

const timestamp = '2026-06-12T10:00:00Z';
const dispatch: TeamActivity = {
  id: 'dispatch', timestamp, stage: 'dispatched', runId: 'old-run', memberId: 'child', memberName: 'Reviewer', preview: 'Old assignment',
};
const reported: TeamActivity = { ...dispatch, id: 'report', stage: 'reported', outcome: 'completed', reportId: 'result' };
const snapshot: TeamSnapshot = {
  revision: 1, truncated: false,
  members: [{ id: 'child', name: 'Reviewer', mission: '', rolePrompt: '', taskContext: '', constraints: '',
    lifecycle: 'active', run: { id: 'new-run', status: 'running', task: 'New assignment' } }],
  reports: [{ id: 'result', memberId: 'child', runId: 'old-run', task: 'Old assignment',
    outcome: 'completed', content: 'Old report', acknowledged: false }],
};

test('uses one row per run and keeps an earlier report out of the member’s current run', () => {
  const old: TeamDispatchSelection = { dispatch, events: [dispatch, reported] };
  const rows = projectAssignments(new Map([['old-run', old]]), snapshot);
  assert.equal(rows.length, 2);
  assert.equal(rows[0]?.state, 'reported');
  assert.equal(rows[0]?.report?.content, 'Old report');
  assert.equal(rows[0]?.run, undefined);
  assert.equal(rows[1]?.state, 'running');
  assert.equal(rows[1]?.report, undefined);
});

test('only explicit review marks a goal met; delivery and acknowledgement have their own labels', () => {
  const injected: TeamActivity = { ...reported, id: 'injected', stage: 'injected' };
  const acknowledged: TeamActivity = { ...reported, id: 'seen', stage: 'acknowledged' };
  const reviewed: TeamActivity = { ...reported, id: 'reviewed', stage: 'reviewed', decision: 'accepted' };
  assert.equal(assignmentRow({ dispatch, events: [dispatch, reported, injected] }, snapshot).state, 'awaitingReview');
  assert.equal(assignmentRow({ dispatch, events: [dispatch, reported, injected, acknowledged] }, snapshot).state, 'unreviewed');
  assert.equal(assignmentRow({ dispatch, events: [dispatch, reported, injected, acknowledged, reviewed] }, snapshot).state, 'accepted');
});

test('keeps an inline historical report event when a current snapshot offers only a summary', () => {
  const focused: TeamDispatchSelection = { dispatch: reported, events: [reported] };
  const row = projectAssignments(new Map(), snapshot, focused).find(item => item.report?.id === 'result');
  assert.deepEqual(row?.selection.events, [reported]);
  assert.equal(row?.ended, false);
});
