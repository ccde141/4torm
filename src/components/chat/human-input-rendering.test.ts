import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LocaleProvider } from '../../i18n/LocaleContext';
import HumanInputList from './HumanInputList';
import PendingHumanInput from './PendingHumanInput';
import type { ChatMessage } from '../../types';
import type { PendingInput } from '../../engine/chat/input-outbox';
import { applyMessageDeletions } from '../../engine/chat/message-deletion';

registerHooks({ load(url, context, nextLoad) {
  return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : nextLoad(url, context);
} });
const { default: MessageItem } = await import('./MessageItem');

const input = { id: 'input', agentId: 'agent', sessionId: 'session', runId: 'run', content: 'Keep the correction' };
const pending: PendingInput = { input, state: 'retained', error: 'Connection lost' };
const message: ChatMessage = { id: 'answer', role: 'assistant', content: '', timestamp: 'now', humanInputs: [
  { ...input, receivedAt: 'now', sequence: 1, state: 'included' },
] };

function renderMessage(msg: ChatMessage, options: Partial<ComponentProps<typeof MessageItem>> = {}) {
  const noop = () => {};
  return renderToStaticMarkup(createElement(LocaleProvider, null, createElement(MessageItem, {
    msg, agent: null, sessionId: 'session', isStreaming: false, isEditing: false, editContent: '',
    setEditContent: noop, onSaveEdit: noop, onCancelEdit: noop, onStartEdit: noop, onDeleteMessage: noop,
    onAskReply: noop, ...options,
  })));
}

test('regular, image-only, and editing messages keep the human bubble', () => {
  const user: ChatMessage = { id: 'instruction', role: 'user', agentId: 'agent', content: 'Check the source',
    timestamp: '2026-11-22T10:00:00Z' };
  const text = renderMessage(user);
  assert.match(text, /chat__message--user[\s\S]*class="chat__bubble"[\s\S]*Check the source/);
  assert.doesNotMatch(text, /chat__human-kind/);
  const attachment = renderMessage({ ...user, content: '', images: [
    { id: 'attachment', name: 'source.png', mimeType: 'image/png', size: 10 },
  ] });
  assert.match(attachment, /chat__message--user[\s\S]*class="chat__bubble"[\s\S]*source\.png/);
  const editing = renderMessage(user, { isEditing: true, editContent: user.content });
  assert.match(editing, /chat__message--user[\s\S]*chat__bubble--editing[\s\S]*<textarea/);
});

test('a recovered interjection keeps its bubble styling without a title, including while editing', () => {
  const [recovered] = applyMessageDeletions([message], new Set([message.id]));
  assert.equal(recovered.inputHistoryState, 'included');
  const html = renderMessage(recovered);
  assert.match(html, /chat__message--steering[\s\S]*class="chat__bubble"><div class="md-bubble">[\s\S]*Keep the correction/);
  const editing = renderMessage(recovered, { isEditing: true, editContent: recovered.content });
  assert.match(editing, /chat__message--steering[\s\S]*class="chat__bubble chat__bubble--editing"><textarea/);
});

test('a linked legacy delegation keeps its action without duplicating the tool card', () => {
  const legacy: ChatMessage = { id: 'legacy-tool', role: 'assistant', content: '', timestamp: '2026-11-22T10:00:00Z',
    toolCall: { toolName: 'start_delegation', result: '{"id":"dispatch"}', params: {}, status: 'success' } };
  const html = renderMessage(legacy, { renderCollaboration: (step, index) => {
    assert.equal(index, 0);
    assert.equal(step.tool, 'start_delegation');
    assert.equal(step.status, 'done');
    return createElement('aside', null, 'Linked delegation');
  } });
  assert.match(html, /monsoon-turn__content[\s\S]*Linked delegation[\s\S]*chat__bubble-actions/);
  assert.doesNotMatch(html, /chat__message--tool|class="chat__bubble"/);
  assert.match(renderMessage(legacy, { renderCollaboration: () => null }), /chat__message--tool[\s\S]*start_delegation/);
});

test('an included receipt ignores stale local errors and recovery buttons', () => {
  const html = renderToStaticMarkup(createElement(LocaleProvider, { children: createElement(HumanInputList,
    { message, pending: [pending], onCheck: () => {} }) }));
  assert.match(html, /chat__message--steering[\s\S]*class="chat__bubble"><div class="md-bubble">Keep the correction/);
  assert.doesNotMatch(html, /Connection lost|<button|chat__input-area/);
});

test('retained receipt recovery stays inside its existing bubble', () => {
  const html = renderToStaticMarkup(createElement(LocaleProvider, { children: createElement(HumanInputList,
    { message: { ...message, humanInputs: [{ ...message.humanInputs![0], state: 'retained' }] },
      pending: [pending], onCheck: () => {} }) }));
  assert.equal(html.match(/Keep the correction/g)?.length, 1);
  assert.match(html, /Connection lost/);
  assert.match(html, /<button/);
  assert.doesNotMatch(html, /chat__input-area/);
});

test('an outbox-only receipt uses a user bubble without offering checks for accepted input', () => {
  const html = renderToStaticMarkup(createElement(PendingHumanInput,
    { pending: { input, state: 'received' }, busy: false, english: false, onCheck: () => {} }));
  assert.match(html, /chat__message--steering[\s\S]*class="chat__bubble"><div class="md-bubble">Keep the correction/);
  assert.match(html, /已接收 · 等待处理/);
  assert.doesNotMatch(html, /chat__input-area|<button/);
});

test('durable and outbox-only receipts show the same tool wait without changing their receipt state', () => {
  const activity = { runId: 'run', phase: 'tool-exec' as const };
  const receipt = { ...message, humanInputs: [{ ...message.humanInputs![0], state: 'received' as const }] };
  const durable = renderToStaticMarkup(createElement(LocaleProvider, { children: createElement(HumanInputList,
    { message: receipt, activity }) }));
  const local = renderToStaticMarkup(createElement(PendingHumanInput,
    { pending: { input, state: 'received' }, activity, busy: false, english: false, onCheck: () => {} }));
  for (const html of [durable, local]) {
    assert.match(html, /已接收 · 等待当前工具结束/);
    assert.match(html, /chat__human-input-status--received/);
    assert.doesNotMatch(html, /已纳入上下文|<button|chat__input-area/);
  }
  assert.equal(receipt.humanInputs[0].state, 'received');
});

test('a legacy skipped-tool notice with no human message does not render a user bubble', () => {
  const html = renderToStaticMarkup(createElement(LocaleProvider, { children: createElement(HumanInputList,
    { message: { ...message, humanInputs: [], inputSkipped: ['run_command: skipped'] } }) }));
  assert.equal(html, '');
});

test('deleting one human message removes only its skipped notice without moving it to the next message', () => {
  const twoInputs: ChatMessage = { ...message, humanInputs: [...message.humanInputs!,
    { ...message.humanInputs![0], id: 'later', sequence: 2, content: 'Later correction' }],
  inputSkipped: ['legacy_tool: skipped', { inputId: input.id, tool: 'run_command' }, { inputId: 'later', tool: 'read_file' }] };
  const render = (source: ChatMessage, inputId: string) => renderToStaticMarkup(createElement(LocaleProvider,
    { children: createElement(HumanInputList, { message: source, inputId }) }));
  assert.match(render(twoInputs, input.id), /run_command/);
  assert.doesNotMatch(render(twoInputs, 'later'), /run_command/);
  const [updated] = applyMessageDeletions([twoInputs], new Set([input.id]));
  const remaining = render(updated, 'later');
  assert.match(remaining, /Later correction/);
  assert.match(remaining, /read_file/);
  assert.doesNotMatch(remaining, /run_command|legacy_tool/);
});
