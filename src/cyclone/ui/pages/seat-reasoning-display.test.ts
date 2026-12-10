import assert from 'node:assert/strict';
import test from 'node:test';
import { contextToDisplay, type DisplayMessage } from './messageDisplay';
import { projectSeatTimeline } from './seat-turn-projection';
import { seatHistoryBeforeLive } from './seat-live-history';
import { messagePageOffsets } from '../../../engine/text-display/text-pages';

const thought = (label: string, length: number) => `${label}-START\n${'思考'.repeat(length)}\n${label}-END`;
const input: DisplayMessage = { id: 'input', role: 'user', inputMessageId: 'run-current', content: 'work' };

test('unfinished checkpoints preserve long reasoning, including reasoning-only assistant messages', () => {
  const first = thought('FIRST', 24_000);
  const second = thought('SECOND', 20_000);
  const stored = [{ role: 'user', content: 'work', inputMessageId: 'run-current' },
    { role: 'assistant', content: '', reasoningContent: first },
    { role: 'assistant', content: 'checking', reasoningContent: second,
      toolCalls: [{ id: 'read-1', name: 'read', arguments: '{}' }] },
    { role: 'tool', content: 'result', toolCallId: 'read-1' }];
  const original = structuredClone(stored);
  const display = contextToDisplay(stored);
  assert.equal(display[1].reasoning, first);
  assert.equal(display[1].sourceIndex, 1);
  assert.equal(display[2].reasoning, second);
  const timeline = projectSeatTimeline(display);
  assert.equal(timeline.filter(item => item.kind === 'turn').length, 1);
  const turn = timeline.find(item => item.kind === 'turn');
  assert.equal(turn?.kind === 'turn' ? turn.turn.reasoning : '', `${first}\n\n${second}`);
  const text = turn?.kind === 'turn' ? turn.turn.reasoning! : '';
  const offsets = messagePageOffsets(text, 16_384);
  assert.ok(offsets.length > 5);
  assert.equal(offsets.slice(0, -1).map((start, index) => text.slice(start, offsets[index + 1])).join(''), text);
  assert.deepEqual(stored, original);
});

test('completed aggregate replaces per-request display copies without losing the next unfinished thought', () => {
  const display = contextToDisplay([
    { role: 'user', content: 'work' },
    { role: 'assistant', content: 'step', reasoningContent: 'first' },
    { role: 'assistant', content: 'done', reasoningContent: 'second', reasoning: 'firstsecond' },
    { role: 'assistant', content: '', reasoningContent: 'continued' },
  ]);
  assert.deepEqual(display.filter(message => message.reasoning).map(message => message.reasoning), ['firstsecond', 'continued']);
});

test('an aggregate in a different human turn does not hide earlier unfinished reasoning', () => {
  const display = contextToDisplay([
    { role: 'user', content: 'one' }, { role: 'assistant', content: '', reasoningContent: 'early' },
    { role: 'user', content: 'two' }, { role: 'assistant', content: 'done', reasoning: 'later' },
  ]);
  assert.deepEqual(display.filter(message => message.reasoning).map(message => message.reasoning), ['early', 'later']);
});

test('text tool results do not break the aggregate ownership window', () => {
  const display = contextToDisplay([
    { role: 'user', content: 'one' }, { role: 'assistant', content: 'step', reasoningContent: 'early' },
    { role: 'user', content: '{"type":"tool_result","name":"read","content":"file","ok":true}' },
    { role: 'assistant', content: 'done', reasoning: 'earlylater' },
  ]);
  assert.deepEqual(display.filter(message => message.reasoning).map(message => message.reasoning), ['earlylater']);
});

test('a complete live stream owns only its matching input, avoiding a duplicate checkpoint bubble', () => {
  const history: DisplayMessage[] = [
    { id: 'old-user', role: 'user', inputMessageId: 'run-old', content: 'old' },
    { id: 'old-answer', role: 'assistant', content: 'old answer', reasoning: 'old thought' },
    input,
    { id: 'checkpoint', role: 'assistant', content: 'step', reasoning: 'partial thought' },
  ];
  const original = structuredClone(history);
  assert.deepEqual(seatHistoryBeforeLive(history, input, true), history.slice(0, 3));
  assert.equal(seatHistoryBeforeLive(history, input, false), history);
  assert.equal(seatHistoryBeforeLive(history, { ...input, inputMessageId: 'other' }, true), history);
  assert.equal(seatHistoryBeforeLive(history, { ...input, inputMessageId: undefined }, true), history);
  assert.deepEqual(history, original);
  const intervened = [...history, { id: 'new-human', role: 'user' as const, content: 'new' }];
  assert.equal(seatHistoryBeforeLive(intervened, input, true), intervened);
});
