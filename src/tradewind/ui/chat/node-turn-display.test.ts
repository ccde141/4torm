import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChatMessage, ToolStep } from '../../../types';
import { projectNodeHistoryMessages } from './agent-chat-runtime';
import { finishNodeAnswer, projectNodeTurn, recordNodeToolBoundary } from './node-turn-display';

const read: ToolStep = { tool: 'read_file', args: {}, status: 'done' };
const ask: ToolStep = { tool: 'ask', args: { question: '先处理哪一项？', options: ['甲', '乙'] }, status: 'pending' };
const input: ChatMessage = { id: 'agent', role: 'assistant', timestamp: '', content: '先核对资料。' };

test('流式询问保持外层收尾与原有键，工具前说明进入工作过程', () => {
  const working = recordNodeToolBoundary({ ...input, toolSteps: [read] }, 0);
  const responding = { ...working, content: input.content + '\n\n资料已核对。' };
  const asking = recordNodeToolBoundary({ ...responding, toolSteps: [read, ask] }, 1);
  const parts = projectNodeTurn(asking);
  assert.deepEqual(parts.map(part => part.kind), ['work', 'answer', 'question']);
  assert.deepEqual(parts[0], { kind: 'work', key: 'work/0',
    items: [{ kind: 'note', content: input.content }, { kind: 'tool', index: 0, step: read }] });
  assert.deepEqual(parts[1], projectNodeTurn(responding).at(-1));
  assert.equal(parts[1].kind === 'answer' && parts[1].content, '资料已核对。');
  assert.equal(parts[2].kind === 'question' && parts[2].step, ask);
  assert.deepEqual(projectNodeTurn(finishNodeAnswer(asking, '先核对资料。\n\n资料已核对。')), parts);
  assert.deepEqual(projectNodeTurn(finishNodeAnswer(asking, '资料已核对。')), parts);
});

test('真实的尾包正文可以与中途发言同文，且后到工具不折叠已发出的询问', () => {
  const working = recordNodeToolBoundary({ ...input, toolSteps: [read] }, 0);
  const completed = finishNodeAnswer(working, input.content);
  assert.equal(projectNodeTurn(completed).at(-1)?.kind, 'answer');
  const asking = recordNodeToolBoundary({ ...input, toolSteps: [ask] }, 0);
  const next = recordNodeToolBoundary({ ...asking, toolSteps: [ask, read], content: input.content + '继续核对。' }, 1);
  assert.deepEqual(projectNodeTurn(next).map(part => part.kind), ['answer', 'question', 'work']);
  assert.deepEqual(projectNodeTurn(next).at(-1), { kind: 'work', key: 'work/1',
    items: [{ kind: 'note', content: '继续核对。' }, { kind: 'tool', index: 1, step: read }] });
});

test('快照保持普通工具的中途说明与询问前正文的归属', () => {
  const rows = projectNodeHistoryMessages([
    { role: 'assistant', content: '先核对资料。', toolSteps: [read] },
    { role: 'assistant', content: '资料已核对。', toolSteps: [{ ...ask, status: 'done', result: '甲' }] },
  ], () => 'next');
  assert.deepEqual(projectNodeTurn(rows[0]).map(part => part.kind), ['work']);
  const last = projectNodeTurn(rows[1]);
  assert.deepEqual(last.map(part => part.kind), ['answer', 'question']);
  assert.equal(last[1].kind === 'question' && last[1].step.result, '甲');
});

test('未实际执行的历史调用保留诊断，并让正文和询问继续显示在外层', () => {
  const [row] = projectNodeHistoryMessages([{ role: 'assistant', content: '资料已核对。',
    toolSteps: [{ ...read, status: 'error', unexecuted: true, result: '未收到工具执行结果' }, ask] }], () => 'next');
  const parts = projectNodeTurn(row);
  assert.deepEqual(parts.map(part => part.kind), ['work', 'answer', 'question']);
  assert.deepEqual(parts[0].kind === 'work' && parts[0].items.map(item => item.kind), ['tool']);
  assert.equal(parts[1].kind === 'answer' && parts[1].content, '资料已核对。');
});
