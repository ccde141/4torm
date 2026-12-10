import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChatMessage } from '../../types';
import { collaborationActivityTimeline, readCollaborationSnapshot, type CollaborationActivity } from './collaboration-timeline';

const agent = { feature: 'monsoon', title: 'Monsoon', role: 'agent' } as const;
const coordinator = { feature: 'custom_test', title: 'Custom area', role: 'coordinator' } as const;
const at = (minute: number) => `2026-11-20T14:${String(minute).padStart(2, '0')}:00Z`;
const activity = (stage: CollaborationActivity['stage'], minute: number, sequence = minute): CollaborationActivity => ({
  id: `activity-${stage}`, collaborationId: 'one', timestamp: at(minute), sequence, stage,
  source: stage === 'dispatched' || stage === 'accepted' ? agent : coordinator,
  target: stage === 'dispatched' || stage === 'accepted' ? coordinator : agent,
});
const chat = (id: string, role: ChatMessage['role'], minute: number): ChatMessage => ({
  id, role, content: id, timestamp: at(minute),
});

test('complete snapshots keep core ordering and visible directions while stripping internal fields', () => {
  const dispatched = activity('dispatched', 1);
  const progress = activity('progress', 2, 3);
  const delivery = { ...activity('delivery', 2), collaborationId: 'another' };
  const data = JSON.stringify({ events: [
    dispatched,
    { ...progress, source: { ...progress.source, hidden: 'internal reference' } },
    { ...delivery, text: 'internal report', receiptCount: 2 },
  ] });
  assert.deepEqual(readCollaborationSnapshot(data), [dispatched, progress, { ...delivery, receiptCount: 2 }]);
  assert.deepEqual(readCollaborationSnapshot('{"events":[]}'), []);
});

test('duplicate IDs and malformed snapshots are rejected rather than repaired', () => {
  const dispatched = activity('dispatched', 1);
  assert.equal(readCollaborationSnapshot(JSON.stringify({ events: [dispatched, { ...dispatched, sequence: 2 }] })), undefined);
  assert.equal(readCollaborationSnapshot(JSON.stringify({ events: [{ ...dispatched, stage: 'other' }] })), undefined);
  assert.equal(readCollaborationSnapshot(JSON.stringify({ events: [{ ...dispatched, receiptCount: -1 }] })), undefined);
  assert.equal(readCollaborationSnapshot('{broken payload'), undefined);
});

test('events are siblings of whole bubbles and reports for the agent stay in linked details', () => {
  const asking = chat('user-original', 'user', 0);
  const running = chat('existing-assistant', 'assistant', 1);
  running.humanInputs = [{ id: 'true-input', content: 'Human steering', runId: 'run', sequence: 1,
    receivedAt: at(4), state: 'included' }];
  const followup = chat('actual-next-user', 'user', 6);
  const events = [
    activity('dispatched', 1), activity('progress', 2), activity('question', 3), activity('delivery', 5), activity('accepted', 7),
  ];
  const projected = collaborationActivityTimeline([asking, running, followup], events, false);
  assert.deepEqual(projected.rows.flatMap(row => row.kind === 'message' ? row.message.id : row.activity.stage),
    ['user-original', 'existing-assistant', 'dispatched', 'delivery', 'actual-next-user', 'accepted']);
  assert.deepEqual(projected.details.get('one'), events);
  assert.equal(projected.rows[1].kind === 'message' && projected.rows[1].message, running);
  assert.equal(running.humanInputs[0].id, 'true-input');
});

test('earlier activity appears with the older history while current rows link to the whole record', () => {
  const first = chat('loaded-bubble', 'assistant', 3);
  const events = [activity('dispatched', 1), activity('question', 2), activity('failure', 4)];
  const window = collaborationActivityTimeline([first], events, true);
  assert.deepEqual(window.rows.map(row => row.kind === 'message' ? row.message.id : row.activity.stage), ['loaded-bubble', 'failure']);
  assert.deepEqual(window.details.get('one'), events);
  const complete = collaborationActivityTimeline([first], events, false);
  assert.deepEqual(complete.rows.map(row => row.kind === 'message' ? row.message.id : row.activity.stage),
    ['dispatched', 'loaded-bubble', 'failure']);
});
