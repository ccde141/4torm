import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChatMessage } from '../../types';
import type { CollaborationActivity } from './collaboration-timeline';
import { projectMonsoonTranscript } from './monsoon-transcript';

const timestamp = '2026-11-22T06:00:00Z';
const assistant: ChatMessage = {
  id: 'run', role: 'assistant', timestamp, content: 'reply',
  activitySequence: [{ kind: 'text', content: 'reply' }],
};
const marker: ChatMessage = {
  id: 'marker', role: 'system', type: 'compact-marker', timestamp, content: 'handoff',
  execution: { assistantId: assistant.id, toolOffset: 0 },
};

test('only a visible execution row owns its compaction and the original records are retained', () => {
  const messages = [marker, assistant];
  assert.deepEqual(projectMonsoonTranscript(messages, [], false, 2).rows, [
    { kind: 'message', message: assistant, inlineInputs: true, compactionMarkers: [marker] },
  ]);
  assert.deepEqual(messages, [marker, assistant]);
  assert.deepEqual(projectMonsoonTranscript(messages, [], false, 2, assistant.id).rows.map(row =>
    row.kind === 'message' ? row.message.id : row.activity.id), [marker.id, assistant.id]);
  assert.deepEqual(projectMonsoonTranscript([assistant, marker], [], false, 1).rows, [
    { kind: 'message', message: marker, inlineInputs: false, compactionMarkers: undefined },
  ]);
});

test('legacy assistant records and their standalone handoffs retain their established rows', () => {
  const legacy = { ...assistant, activitySequence: undefined };
  const transcript = projectMonsoonTranscript([marker, legacy], [], false, 2);
  assert.deepEqual(transcript.rows, [
    { kind: 'message', message: marker, inlineInputs: false, compactionMarkers: undefined },
    { kind: 'message', message: legacy, inlineInputs: false, compactionMarkers: undefined },
  ]);
});

test('a cross-area delegation stays at its confirmed tool step as later reports arrive', () => {
  const dispatch: CollaborationActivity = {
    id: 'dispatch', collaborationId: 'work', sequence: 1, timestamp, stage: 'dispatched',
    source: { feature: 'monsoon', title: '季风', role: 'agent' },
    target: { feature: 'tradewind', title: '信风', role: 'coordinator' },
  };
  const delivery: CollaborationActivity = { ...dispatch, id: 'delivered', sequence: 2, stage: 'delivery',
    source: dispatch.target, target: dispatch.source };
  const message: ChatMessage = { ...assistant,
    toolSteps: [{ tool: 'start_delegation', status: 'done', args: { feature: 'tradewind', objective: '运行回归' },
      result: JSON.stringify({ id: 'work' }) }],
    activitySequence: [{ kind: 'text', content: '交给信风' }, { kind: 'tool', index: 0 }, { kind: 'text', content: '继续' }],
  };
  const transcript = projectMonsoonTranscript([message], [dispatch, delivery], false, 4);
  assert.equal(transcript.rows.length, 1);
  const [row] = transcript.rows;
  assert.equal(row.kind, 'message');
  assert.deepEqual(row.dispatches?.get(0), { activity: dispatch, objective: '运行回归' });
  assert.deepEqual(transcript.collaborationRecords.get('work'), [dispatch, delivery]);
  assert.equal(message.toolSteps?.[0].result, '{"id":"work"}');

  const incompatible = { ...message, toolSteps: [{ ...message.toolSteps![0], status: 'error' as const }] };
  assert.deepEqual(projectMonsoonTranscript([incompatible], [dispatch], false, 4).rows.map(item => item.kind), ['message', 'collaboration']);
  assert.deepEqual(projectMonsoonTranscript([message], [dispatch], false, 4, message.id).rows.map(item => item.kind), ['message', 'collaboration']);
});
