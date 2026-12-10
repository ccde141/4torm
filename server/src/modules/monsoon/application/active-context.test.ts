import assert from 'node:assert/strict';
import test from 'node:test';
import { activeMonsoonMessages, projectMonsoonContext } from './active-context.js';
import type { MonsoonMessage } from '../domain/session.js';

const message = (id: string, role: MonsoonMessage['role'], content: string,
  extra: Record<string, unknown> = {}): MonsoonMessage => ({
  id, role, content, timestamp: '2026-10-10T00:00:00.000Z', ...extra,
});

test('active context keeps latest summary and exact tool history, never pre-summary raw', () => {
  const messages = [message('old', 'user', 'archived'),
    message('marker', 'system', 'summary', { type: 'compact-marker', contextExact: true,
      nativeContext: [{ role: 'system', content: 'summary' },
        { role: 'assistant', content: '', toolCalls: [{ id: 'call', name: 'read', arguments: '{}' }] },
        { role: 'tool', content: 'evidence', toolCallId: 'call' }] }),
    message('answer', 'assistant', 'done'), message('new', 'user', 'continue')];
  assert.equal(activeMonsoonMessages({ messages }).length, 3);
  const context = projectMonsoonContext({ messages });
  assert.deepEqual(context.map(item => item.content), ['summary', '', 'evidence', 'done', 'continue']);
  assert.equal(context[2]?.toolCallId, 'call');
});

test('raw display messages can be context-omitted after exact Tide checkpoint', () => {
  const context = projectMonsoonContext({ messages: [
    message('marker', 'system', 'summary', { type: 'compact-marker', contextOmitted: true }),
    message('user', 'user', 'question', { contextOmitted: true }),
    message('answer', 'assistant', 'answer', { contextExact: true, nativeContext: [
      { role: 'system', content: 'summary' }, { role: 'user', content: 'question' },
      { role: 'assistant', content: 'answer' }] }),
  ] });
  assert.deepEqual(context.map(item => item.content), ['summary', 'question', 'answer']);
});

test('unfinished placeholder is excluded but interrupted tool evidence is preserved', () => {
  const context = projectMonsoonContext({ messages: [
    message('question', 'user', 'question'),
    message('work', 'assistant', 'partial', { toolSteps: [
      { tool: 'read', args: { path: 'file' }, result: 'found', status: 'done' }], streamStopped: true }),
    message('pending', 'assistant', '', { runCommitted: false, streamingPhase: 'llm-waiting' }),
  ] });
  assert.equal(context.filter(item => item.role === 'tool').length, 1);
  assert.equal(context.at(-1)?.content.includes('人类停止'), true);
});

test('legacy tool evidence restores MCP media references and its failure status', () => {
  const toolImages = [{ id: 'f4f82d73-4c42-4b3f-95b5-a8646ab58d9f', name: 'screen.png', mimeType: 'image/png', size: 8 }];
  const context = projectMonsoonContext({ messages: [message('answer', 'assistant', 'done', {
    toolSteps: [{ tool: 'mcp:demo:observe', args: {}, result: 'metadata', ok: false, toolImages }],
  })] });
  assert.deepEqual(context.find(message => message.role === 'tool')?.toolImages, toolImages);
  assert.equal(context.find(message => message.role === 'tool')?.toolOk, false);
  assert.doesNotMatch(JSON.stringify(context), /base64|data:image/);
});

test('legacy tool-step history keeps readable reasoning even without an answer', () => {
  const context = projectMonsoonContext({ messages: [message('legacy', 'assistant', '', {
    reasoningContent: 'Next inspect the second file.',
    toolSteps: [{ tool: 'read', args: { path: 'first' }, result: 'first result' }],
  })] });
  assert.deepEqual(context, [
    { role: 'assistant', content: '', toolCalls: [{ id: 'legacy-tool-0', name: 'read', arguments: '{"path":"first"}' }] },
    { role: 'tool', toolCallId: 'legacy-tool-0', content: 'first result' },
    { role: 'assistant', content: '', reasoningContent: 'Next inspect the second file.' },
  ]);
});

test('current model context includes answered human questions and unclaimed native reasoning', () => {
  const context = projectMonsoonContext({ messages: [
    message('ask', 'assistant', 'Choose a format', { ask: { answered: true, reply: 'Markdown' } }),
    message('answer', 'assistant', 'first\n\nfinal', { reasoningContent: 'beforeafter', nativeContext: [
      { role: 'assistant', content: 'first', reasoningContent: 'before' },
    ] }),
  ] });
  assert.deepEqual(context.map(item => [item.role, item.content]), [
    ['assistant', 'Choose a format'], ['user', 'Markdown'], ['assistant', 'first'], ['assistant', 'final'],
  ]);
  assert.equal(context.at(-1)?.reasoningContent, 'after');
  assert.equal(context[1]?.origin, 'human');
});

test('raw human input is protected without relabeling explicit framework notices', () => {
  const context = projectMonsoonContext({ messages: [message('human', 'user', 'continue'),
    message('framework', 'user', 'internal notice', { origin: 'framework' })] });
  assert.deepEqual(context.map(message => message.origin), ['human', 'framework']);
});
