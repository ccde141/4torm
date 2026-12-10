import assert from 'node:assert/strict';
import test from 'node:test';
import { runReActLoopNative } from '../../shared/react/native-loop.js';
import { legacyToolArguments } from '../../shared/tool-arguments.js';
import type { ContextMessage } from '../../shared/types.js';
import { runReActLoop } from './tradewind-react-adapter.js';
import { runTradewindReActNative } from './native-adapter.js';
import { buildEnvelopeToolDefs } from './virtual-tools.js';
import { EnvelopeDraft, execEnvelopeToolOutcome, isEnvelopeRound } from './envelope-draft.js';
import { envelopeCompletionReminder, resolveHandoffCompletion } from './handoff-completion.js';
import { buildConditionalHandoffPrompt } from './handoff-prompt.js';

const routes = [
  { edgeId: 'review-rework', targetNodeId: 'writer', label: '制作' },
  { edgeId: 'review-output', targetNodeId: 'output', label: '交付' },
];

test('native 完成工具与文本 JSON 完成工具走同一单目标封口，完成后不再执行额外工具', async () => {
  for (const native of [true, false]) {
    const draft = new EnvelopeDraft(routes);
    let calls = 0;
    let toolCalls = 0;
    const tools = { call: async (tool: string, args: Record<string, string>) => {
      toolCalls++;
      return execEnvelopeToolOutcome(draft, tool, args);
    } };
    const args = { targetNodeId: 'writer', note: '字号过小，请按原要求修订。' };
    const nativeResult = native ? await runReActLoopNative({
      messages: [], llm: { call: async () => { calls++; return { content: '', finishReason: 'tool_calls',
        toolCalls: [
          { id: 'complete', name: 'complete_task', arguments: JSON.stringify(args) },
          { id: 'bad-second', name: 'envelope_add', arguments: JSON.stringify({ text: '不能执行' }) },
        ] }; } }, tools, toolDefs: buildEnvelopeToolDefs(routes), completion: { tool: 'complete_task' },
    }) : await runReActLoop({ messages: [], llm: { call: async () => {
      calls++; return { content: JSON.stringify({ type: 'tool_call', name: 'complete_task', arguments: args }), finishReason: 'stop' };
    } }, tools, allowedTools: buildEnvelopeToolDefs(routes).map(tool => tool.name), completion: { tool: 'complete_task' } });
    const result = resolveHandoffCompletion(nativeResult, draft, true);
    assert.deepEqual(result.target, { targetNodeId: 'writer', edgeId: 'review-rework' });
    assert.match(result.content, /字号过小/);
    assert.equal(calls, 1);
    assert.equal(toolCalls, 1);
    assert.equal(execEnvelopeToolOutcome(draft, 'complete_task', { targetNodeId: 'output' }).ok, false);
  }
});

test('非法、缺失及多目标不能封口，正文或强制兜底不能误当成功交接', async () => {
  for (const args of [{ targetNodeId: 'missing' }, {}, { targetNodeId: 'writer', edgeId: 'review-output' },
    { targetNodeId: ['writer', 'output'] }]) {
    const draft = new EnvelopeDraft(routes);
    assert.equal(execEnvelopeToolOutcome(draft, 'complete_task', args as Record<string, string>).ok, false);
    assert.equal(draft.getSelectedTarget(), undefined);
  }
  const draft = new EnvelopeDraft(routes);
  const text = await runReActLoop({ messages: [], llm: { call: async () => ({ content: '我已完成', finishReason: 'stop' }) },
    tools: { call: async (tool, args) => execEnvelopeToolOutcome(draft, tool, args) },
    allowedTools: ['complete_task'], completion: { tool: 'complete_task' } });
  assert.equal(resolveHandoffCompletion(text, draft, true).target, undefined);
  assert.equal(text.termination.status, 'failed');
  if (text.termination.status === 'failed') assert.equal(text.termination.error.code, 'REACT_COMPLETION_REQUIRED');
  draft.complete('已有内容', { targetNodeId: 'output' });
  assert.throws(() => resolveHandoffCompletion({ autoOutcome: 'anomaly' as const,
    termination: { status: 'anomaly' } }, draft, true), /有效的单目标封口/);
});

for (const native of [true, false]) for (const sealsAfterReminder of [true, false]) {
  test(`${native ? '原生' : '文本'}信封轮${sealsAfterReminder ? '被提醒后显式封口' : '提醒耗尽后失败'}`, async () => {
    const draft = new EnvelopeDraft(routes);
    const messages: ContextMessage[] = [{ role: 'user', content: '请评审并交付' }];
    let calls = 0;
    let toolCalls = 0;
    const args = { targetNodeId: 'output', note: '评审通过' };
    const toolCaller = { call: async (tool: string, input: Record<string, unknown>) => {
      toolCalls++;
      return execEnvelopeToolOutcome(draft, tool, legacyToolArguments(input));
    } };
    function shouldSeal(context: ContextMessage[]) {
      calls++;
      if (calls === 1) return false;
      assert.equal(context.at(-1)?.origin, 'framework');
      assert.match(context.at(-1)?.content ?? '', /本轮是信封轮.*complete_task/);
      return sealsAfterReminder;
    }
    const completion = { tool: 'complete_task' };
    const toolDefs = buildEnvelopeToolDefs(routes);
    const result = native ? await runTradewindReActNative({
      dataDir: 'fixture', model: 'fixture', temperature: 0, messages, toolDefs, toolCaller, completion,
      llmTransform: () => ({ call: async context => shouldSeal(context)
        ? { content: '', finishReason: 'tool_calls', toolCalls: [{ id: 'finish', name: 'complete_task', arguments: JSON.stringify(args) }] }
        : { content: '我已完成', finishReason: 'stop' } }),
    }) : await runReActLoop({
      messages, tools: toolCaller, allowedTools: toolDefs.map(tool => tool.name), completion,
      llm: { call: async context => ({ finishReason: 'stop', content: shouldSeal(context)
        ? JSON.stringify({ type: 'tool_call', name: 'complete_task', arguments: args }) : '我已完成' }) },
    });
    if (sealsAfterReminder) {
      assert.equal(calls, 2);
      assert.equal(toolCalls, 1);
      assert.equal(result.termination.status, 'succeeded');
      assert.deepEqual(draft.getSelectedTarget(), { targetNodeId: 'output', edgeId: 'review-output' });
    } else {
      assert.equal(calls, 4);
      assert.equal(toolCalls, 0);
      assert.equal(result.termination.status, 'failed');
      if (result.termination.status === 'failed') assert.equal(result.termination.error.code, 'REACT_COMPLETION_REQUIRED');
      assert.equal(draft.getSelectedTarget(), undefined);
    }
  });
}

test('原生工具循环整体轮数耗尽时不会代为封口', async () => {
  const tools: string[] = [];
  const result = await runReActLoopNative({
    messages: [], maxTurns: 1, toolDefs: buildEnvelopeToolDefs(routes),
    llm: { call: async () => ({ content: '', finishReason: 'tool_calls',
      toolCalls: [{ id: 'draft', name: 'envelope_add', arguments: '{"text":"尚在处理"}' }] }) },
    tools: { call: async tool => { tools.push(tool); return '已更新草稿'; } },
    completion: { tool: 'complete_task', reminder: envelopeCompletionReminder('complete_task') },
  });
  assert.deepEqual(tools, ['envelope_add']);
  assert.equal(result.termination.status, 'failed');
  if (result.termination.status === 'failed') assert.equal(result.termination.error.code, 'REACT_TURN_LIMIT');
  assert.equal(result.autoOutcome, undefined);
});

test('信封工具权取决于消息来源，文本协议可完成正式交接', () => {
  assert.equal(isEnvelopeRound('human'), false);
  assert.equal(isEnvelopeRound('contact'), false);
  assert.equal(isEnvelopeRound('envelope'), true);
  const textPrompt = buildConditionalHandoffPrompt(routes, false);
  assert.match(textPrompt, /review-rework/);
  assert.match(textPrompt, /"type":"tool_call"/);
  assert.match(textPrompt, /不能广播、分裂/);
});

test('text 信封轮中止不产生封口结果，模型真实失败保持失败', async () => {
  const abort = new AbortController(); abort.abort();
  const draft = new EnvelopeDraft(routes);
  const input = { messages: [], tools: { call: async (tool: string, args: Record<string, string>) => execEnvelopeToolOutcome(draft, tool, args) },
    allowedTools: ['complete_task'], completion: { tool: 'complete_task' } };
  const stopped = await runReActLoop({ ...input, signal: abort.signal,
    llm: { call: async () => { throw new Error('不应调用模型'); } } });
  assert.equal(stopped.termination.status, 'aborted');
  assert.equal(draft.getSelectedTarget(), undefined);
  const failed = await runReActLoop({ ...input, llm: { call: async () => { throw new Error('真实网络故障'); } } });
  assert.equal(failed.termination.status, 'failed');
  assert.equal(draft.getSelectedTarget(), undefined);
});
