import { applyMessageDeletions } from './message-deletion';
import { executionSegments } from './execution-segments';
import { MonsoonMessageProjection } from './monsoon-projection';
import assert from 'node:assert/strict';
import test from 'node:test';
import { applyInputEvent, recoverInputMessages, editInputAnswer } from './input-events.js';
import { buildConversationHistory } from './conversation-history.js';
import type { ChatMessage } from '../../types/index.js';

const message: ChatMessage = { id: 'answer', role: 'assistant', content: 'visible answer', timestamp: 'now', inputRunId: 'run' };
const receipt = { id: 'input', content: 'human correction', runId: 'run', sequence: 1, receivedAt: 'now' };
const context = [{ role: 'assistant' as const, content: 'first plan' },
  { role: 'user' as const, content: receipt.content }, { role: 'assistant' as const, content: 'revised' }];

test('receipt and checkpoint converge regardless of HTTP/SSE order, without duplicate history', () => {
  let messages = applyInputEvent([message], 'answer', { type: 'input-context', runId: 'run',
    checkpoint: { context, includedIds: ['input'], closed: false } });
  messages = applyInputEvent(messages, 'answer', { type: 'input-received', receipt });
  messages = applyInputEvent(messages, 'answer', { type: 'input-received', receipt });
  assert.equal(messages[0].humanInputs?.length, 1);
  assert.equal(messages[0].humanInputs?.[0].state, 'included');
  assert.deepEqual(buildConversationHistory(messages), context);
});

test('retained messages are visible but never automatically enter model history', () => {
  let messages = applyInputEvent([message], 'answer', { type: 'input-received', receipt });
  messages = applyInputEvent(messages, 'answer', { type: 'input-closed', runId: 'run', retained: [receipt] });
  assert.equal(messages[0].humanInputs?.[0].state, 'retained');
  assert.equal(buildConversationHistory(messages).some(item => item.content === receipt.content), false);
});

test('foreign run event cannot change the assistant message', () => {
  assert.deepEqual(applyInputEvent([message], 'answer', { type: 'input-received', receipt: { ...receipt, runId: 'other' } }), [message]);
});

test('fresh read recovers persisted inputs and exact context without triggering any POST', async () => {
  let requests = 0;
  const result = await recoverInputMessages([message], 'agent', 'session', async (_input, init) => {
    requests++;
    assert.equal(init?.method ?? 'GET', 'GET');
    return Response.json({ entries: [receipt], checkpoint: { context, includedIds: ['input'], closed: false }, active: false });
  });
  assert.equal(requests, 1);
  assert.equal(result[0].humanInputs?.[0].state, 'included');
  assert.deepEqual(buildConversationHistory(result), context);
});

test('failed recovery is shown and does not destroy locally saved messages', async () => {
  const result = await recoverInputMessages([message], 'agent', 'session', async () => new Response('failed', { status: 500 }));
  assert.equal(result[0].content, message.content);
  assert.ok(result[0].inputRecoveryError);
});

test('inactive execution without human input is closed after recovery instead of polled forever', async () => {
  const result = await recoverInputMessages([message], 'agent', 'session', async () =>
    Response.json({ entries: [], active: false }));
  assert.equal(result[0].inputClosed, true);
});

test('human ask confirmation is preserved when a steering run suspended', () => {
  assert.deepEqual(buildConversationHistory([{ ...message, inputRunId: undefined, content: 'Approve?',
    ask: { question: 'Approve?', answered: true, reply: 'Yes, only files in workspace' } }]), [
    { role: 'assistant', content: 'Approve?' }, { role: 'user', content: 'Yes, only files in workspace' },
  ]);
});

test('editing final text keeps consumed human input and intermediate tool history', () => {
  const edited = editInputAnswer({ ...message, nativeContext: context, contextExact: true }, 'edited final');
  assert.deepEqual(buildConversationHistory([edited]), [...context.slice(0, -1), { role: 'assistant', content: 'edited final' }]);
  assert.equal(edited.inputClosed, true);
});


test('live input and replay place the user between the preceding prose and the continued response', () => {
  const assistant: ChatMessage = { id: 'run', inputRunId: 'run', role: 'assistant', timestamp: '2026-11-19T00:00:00Z', content: '' };
  const projection = new MonsoonMessageProjection([assistant], 'run', 'agent', () => 'unused');
  const receipt = { id: 'input', runId: 'run', sequence: 1, receivedAt: assistant.timestamp, content: 'change direction' };
  projection.apply({ type: 'reasoning', content: 'first thought' });
  projection.apply({ type: 'token', content: 'before input' });
  projection.apply({ type: 'input-received', receipt });
  projection.apply({ type: 'input-received', receipt });
  projection.apply({ type: 'reasoning', content: 'next thought' });
  projection.apply({ type: 'token', content: 'after input' });
  const split = executionSegments(projection.messages[0]);
  assert.deepEqual(split.segments.map(segment => [segment.humanInput?.inputId, segment.answer,
    segment.reasoningStart, segment.reasoningEnd]), [[undefined, 'before input', 0, 13], ['input', undefined, 13, 25]]);
  assert.equal(split.answer, 'after input');
  const [deleted] = applyMessageDeletions(projection.messages, new Set([receipt.id]));
  const afterDeletion = executionSegments(deleted);
  assert.equal(deleted.humanInputs?.length, 0);
  assert.equal(afterDeletion.segments.length, 2);
  assert.equal(afterDeletion.segments[0].answer, 'before input');
  assert.equal(afterDeletion.segments[0].reasoningEnd, 13);
  assert.equal(afterDeletion.answer, 'after input');
});

test('deleting a reply keeps the human input, and deleting an input keeps the reply and its other context', () => {
  const timestamp = '2026-11-19T00:00:00Z';
  const assistant: ChatMessage = {
    id: 'run', inputRunId: 'run', role: 'assistant', timestamp, content: 'answer',
    contextExact: true, inputIncludedIds: ['keep', 'remove'],
    humanInputs: [
      { id: 'keep', runId: 'run', sequence: 1, receivedAt: timestamp, state: 'included', content: 'same text' },
      { id: 'remove', runId: 'run', sequence: 2, receivedAt: timestamp, state: 'included', content: 'same text' },
    ],
    nativeContext: [
      { role: 'user', origin: 'human', content: 'same text' },
      { role: 'user', origin: 'human', humanInputId: 'remove', content: 'same text' },
      { role: 'assistant', content: 'answer' },
    ],
  };
  const [reply] = applyMessageDeletions([assistant], new Set(['remove']));
  assert.deepEqual(reply.humanInputs?.map(input => input.id), ['keep']);
  assert.deepEqual(reply.nativeContext, [assistant.nativeContext![0], assistant.nativeContext![2]]);
  const [remaining] = applyMessageDeletions([assistant], new Set(['run', 'remove']));
  assert.deepEqual([remaining.id, remaining.role, remaining.inputHistoryState], ['keep', 'user', 'included']);
  assert.equal(applyMessageDeletions([assistant], new Set(['keep']))[0].nativeContext?.[0].humanInputId, 'remove');
});

test('a late receipt or earlier checkpoint does not regress committed inclusion', () => {
  const assistant: ChatMessage = { id: 'run', inputRunId: 'run', role: 'assistant', timestamp: '2026-11-19T00:00:00Z', content: '' };
  const receipt = { id: 'input', runId: 'run', sequence: 1, receivedAt: assistant.timestamp, content: 'change direction' };
  const initial = applyInputEvent([assistant], 'run', { type: 'input-context', runId: 'run',
    checkpoint: { context: [], closed: true, includedIds: ['input'] } });
  const received = applyInputEvent(initial, 'run', { type: 'input-received', receipt });
  const stale = applyInputEvent(received, 'run', { type: 'input-context', runId: 'run',
    checkpoint: { context: [], closed: false, includedIds: [] } });
  assert.equal(stale[0].humanInputs?.[0].state, 'included');
  assert.equal(stale[0].inputClosed, true);
});
