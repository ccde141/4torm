import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createProvider, patchProvider, findProvider, publicConfiguration } from '../config/provider-store.js';
import { modelHistoryRevision, updateProviderRevisions } from '../config/provider-revisions.js';
import { selectHistoryState, translateReasoningHistory } from './reasoning-history.js';
import { mapProviderMessages, createAssistantContextMessage } from './message-normalization.js';
import { normalizeChatRequestBody } from './request-normalization.js';
import { callLLM, estimateCurrentInput } from '../../engine/shared/llm-bridge.js';
import { runReActLoopNative } from '../../engine/shared/react/native-loop.js';
import { runReActLoop } from '../../engine/shared/react/text-loop.js';
import { buildAnthropicRequest } from '../../engine/shared/provider-transports/anthropic.js';
import type { ContextMessage } from '../../engine/shared/types.js';

const a = { providerId: 'a', model: 'glm-5-local', revision: 'a1' };
const b = { providerId: 'b', model: 'other-model', revision: 'b1' };

test('adapted Chat providers replay same-chain reasoning in their own field across tool requests', () => {
  const targets = [
    ['deepseek', 'deepseek-flash', 'reasoning_content'],
    ['kimi', 'kimi-k3', 'reasoning_content'],
    ['zhipu', 'glm-5.3', 'reasoning_content'],
    ['dashscope', 'qwen3.8-max', 'reasoning_content'],
    ['siliconflow', 'deepseek-ai/DeepSeek-V3.2', 'reasoning_content'],
    ['minimax', 'MiniMax-M3', 'reasoning_content'],
    ['minimax', 'MiniMax-M3.1-Flash', 'reasoning_content'],
    ['minimax', 'MiniMax-M2.7', 'reasoning_details'],
    ['openrouter', 'anthropic/claude-sonnet', 'reasoning_details'],
    ['llama-cpp', 'Qwen3.5-9B', 'reasoning_content'],
    ['lm-studio', 'Qwen3.5-9B', 'reasoning_content'],
    ['lm-studio', 'openai/gpt-oss-20b', 'reasoning'],
    ['ollama', 'qwen3:8b', 'reasoning'],
    ['vllm', 'Qwen/Qwen3-8B', 'reasoning'],
    ['sglang', 'Qwen/Qwen3-8B', 'reasoning_content'],
    ['openai-compatible', 'deepseek-v4.1-flash', 'reasoning_content'],
    ['openai-compatible', 'glm-5.3-flash', 'reasoning_content'],
  ] as const;
  const details = [{ type: 'reasoning.encrypted', data: 'opaque-fixture' }];
  for (const [providerType, model, field] of targets) {
    const state = selectHistoryState([], { providerId: 'fixture', model, revision: 'test' });
    const identity = { baseUrl: 'http://localhost:8080/v1', providerType, model, modelHistoryState: state };
    const calls = [{ id: 'call-1', name: 'read_file', arguments: '{}' }];
    const envelope = field === 'reasoning_details' ? { field, value: details } : undefined;
    const source: ContextMessage[] = [
      { role: 'user', content: 'read the fixture' },
      createAssistantContextMessage('', calls, 'current plan', envelope, state),
      { role: 'tool', toolCallId: 'call-1', content: 'fixture output' },
    ];
    const wire = (history: ContextMessage[]) => normalizeChatRequestBody(identity, {
      messages: mapProviderMessages(history, new Map(), identity),
    }).messages as Array<Record<string, unknown>>;
    const current = wire(source);
    assert.deepEqual(current[1][field], envelope ? details : 'current plan', model);
    assert.deepEqual(current[1].tool_calls, [{
      id: 'call-1', type: 'function', function: { name: 'read_file', arguments: '{}' },
    }], model);
    assert.equal(current[2].tool_call_id, 'call-1', model);
    assert.deepEqual(wire([...source, { role: 'user', content: 'continue' }]).slice(0, current.length), current, model);
    assert.equal(Object.hasOwn(current[1], 'modelHistoryState'), false);
  }
});

test('LM Studio retains reasoning-only messages and drops genuinely empty assistant messages', () => {
  const identity = { baseUrl: 'http://localhost:1234/v1', providerType: 'lm-studio' as const, model: 'openai/gpt-oss-20b' };
  const messages = mapProviderMessages([
    { role: 'assistant', content: '', reasoningContent: 'working plan' },
    { role: 'assistant', content: '' },
  ], new Map(), identity);
  assert.deepEqual(normalizeChatRequestBody(identity, { messages }).messages,
    [{ role: 'assistant', content: '', reasoning: 'working plan' }]);
});

test('an explicit policy wins and official Chat Completions does not assume a compatibility-only field', () => {
  const messages: ContextMessage[] = [{ role: 'assistant', content: 'answer', reasoningContent: 'calculation' }];
  const baseUrl = 'http://localhost:8080/v1';
  assert.deepEqual(mapProviderMessages(messages, new Map(), { baseUrl, model: 'deepseek-v4.1-flash', reasoningHistory: 'omit' }),
    [{ role: 'assistant', content: 'answer' }]);
  assert.deepEqual(mapProviderMessages(messages, new Map(), {
    baseUrl: 'https://api.openai.com/v1', providerType: 'openai-cloud', model: 'o3',
  }), [{ role: 'assistant', content: 'answer' }]);
  assert.throws(() => mapProviderMessages(messages, new Map(), {
    baseUrl, model: 'deepseek-v4.1-flash', reasoningHistory: ['reasoning_content'] as unknown as 'reasoning_content',
  }), /思考历史回传格式无效/);
});

test('a model switch translates readable reasoning blocks without replaying foreign provider state', () => {
  const source = selectHistoryState([], a);
  const toolCalls = [{ id: 'read', name: 'read_file', arguments: '{}' }];
  const messages: ContextMessage[] = [
    createAssistantContextMessage('previous answer', toolCalls, undefined, { field: 'reasoning_details', value: [
      { type: 'reasoning.summary', summary: 'readable summary' },
      { type: 'reasoning.encrypted', data: 'source-only state' },
      { type: 'reasoning.text', text: 'readable detail', signature: 'source signature' },
    ] }, source),
    { role: 'tool', toolCallId: 'read', content: 'file result' },
    createAssistantContextMessage('', undefined, undefined, { field: 'anthropic_thinking', value: [
      { type: 'thinking', thinking: 'readable thought', signature: 'source signature' },
      { type: 'redacted_thinking', data: 'source-only state' },
    ] }, source),
  ];
  const archived = structuredClone(messages);
  assert.deepEqual(translateReasoningHistory(messages, source), archived);
  const translated = translateReasoningHistory(messages, selectHistoryState(messages, b));
  assert.equal(translated[0].content, 'readable summary\n\nreadable detail\n\nprevious answer');
  assert.deepEqual(translated[0].toolCalls, toolCalls);
  assert.deepEqual(translated[1], archived[1]);
  assert.equal(translated[2].content, 'readable thought');
  assert.ok(translated.every(message => message.reasoningEnvelope === undefined));
  assert.deepEqual(messages, archived);
});

test('selection alone is inert; actual switches create new chains without destroying originals', () => {
  const stateA = selectHistoryState([], a);
  const original: ContextMessage[] = [createAssistantContextMessage('body', [{ id: 'call-1', name: 'read', arguments: '{}' }],
    'private reasoning', { field: 'reasoning_details', value: [{ signature: 'opaque' }] }, stateA),
    { role: 'tool', toolCallId: 'call-1', content: 'result' }];
  const backup = structuredClone(original);
  selectHistoryState(original, b); // draft/estimate never changes ownership
  assert.deepEqual(selectHistoryState(original, a), stateA);
  assert.deepEqual(original, backup);
  assert.equal(translateReasoningHistory(original, stateA)[0].reasoningContent, 'private reasoning');
  const stateB = selectHistoryState(original, b);
  const converted = translateReasoningHistory(original, stateB);
  assert.equal(converted[0].content, 'private reasoning\n\nbody');
  assert.equal(converted[0].reasoningEnvelope, undefined);
  assert.equal(converted[0].reasoningContent, undefined);
  assert.deepEqual(converted[0].toolCalls, original[0].toolCalls);
  assert.deepEqual(converted[1], original[1]);
  const afterB = [...original, createAssistantContextMessage('B answer', undefined, 'B thought', undefined, stateB)];
  const returnA = selectHistoryState(afterB, a);
  assert.notEqual(returnA.chainId, stateA.chainId);
  assert.ok(translateReasoningHistory(afterB, returnA).every(message => !message.reasoningEnvelope));
  const afterA = [...afterB, createAssistantContextMessage('new A', undefined, 'new thought', undefined, returnA)];
  const next = translateReasoningHistory(afterA, selectHistoryState(afterA, a));
  assert.equal(next[0].reasoningContent, undefined); // old A cannot silently regain signed status
  assert.equal(next.at(-1)?.reasoningContent, 'new thought');
  assert.deepEqual(original, backup);
});

test('model revisions are private, transactional and isolated from unrelated model/metadata edits', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-revisions-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const created = await createProvider(dir, { baseUrl: 'http://localhost:8080/v1', models: ['A', 'B'] });
  const id = created.id;
  const first = await findProvider(dir, id);
  assert.equal(Object.hasOwn(created, 'modelHistoryRevisions'), false);
  const revisionA = modelHistoryRevision(first, 'A');
  const revisionB = modelHistoryRevision(first, 'B');
  await patchProvider(dir, id, { label: 'renamed', nativeProbe: { A: { native: true, probedAt: 'now' } } });
  assert.equal(modelHistoryRevision(await findProvider(dir, id), 'A'), revisionA);
  await patchProvider(dir, id, { modelReasoningHistory: { A: 'reasoning_content' } });
  const next = await findProvider(dir, id);
  assert.notEqual(modelHistoryRevision(next, 'A'), revisionA);
  assert.equal(modelHistoryRevision(next, 'B'), revisionB);
  await patchProvider(dir, id, { baseUrl: 'http://localhost:8081/v1' });
  assert.notEqual(modelHistoryRevision(await findProvider(dir, id), 'B'), revisionB);
  const stable = modelHistoryRevision(await findProvider(dir, id), 'A');
  await patchProvider(dir, id, { baseUrl: 'http://localhost:8081/v1' });
  assert.equal(modelHistoryRevision(await findProvider(dir, id), 'A'), stable);
  await Promise.all([patchProvider(dir, id, { label: 'latest' }), patchProvider(dir, id, { apiKey: 'test-only-secret' })]);
  assert.equal((await findProvider(dir, id)).label, 'latest');
  assert.notEqual(modelHistoryRevision(await findProvider(dir, id), 'A'), stable);
  const exposed = JSON.stringify(await publicConfiguration(dir));
  assert.ok(!exposed.includes('test-only-secret') && !exposed.includes('modelHistoryRevisions'));
  await assert.rejects(patchProvider(dir, id, { modelHistoryRevisions: { A: 'forged' } }));
});

for (const model of ['glm-5-local', 'deepseek-v4.1-flash']) test(`real bridge replays ${model} reasoning after tools and reload`, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-continuity-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const provider = await createProvider(dir, { baseUrl: 'http://localhost:8080/v1', models: [model, 'other-model'] });
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const requests: Array<Record<string, any>> = [];
  globalThis.fetch = async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ choices: [{ message: { content: 'answer', reasoning_content: 'plan' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 } }));
  };
  const messages: ContextMessage[] = [{ role: 'user', content: 'read the file' }];
  const send = (model: string) => callLLM({ dataDir: dir, fullModelKey: `${provider.id}:${model}`, messages, historyToolTransport: 'native' });
  const first = await send(model);
  messages.push(createAssistantContextMessage('', [{ id: 't1', name: 'read', arguments: '{}' }], first.reasoningContent,
    first.reasoningEnvelope, first.modelHistoryState), { role: 'tool', toolCallId: 't1', content: 'file result' });
  const second = await send(model);
  assert.equal(requests[1].messages[1].reasoning_content, 'plan');
  assert.ok(!JSON.stringify(requests[1]).includes('modelHistoryState'));
  assert.ok(!JSON.stringify(requests[1]).includes(first.modelHistoryState!.revision));
  assert.deepEqual(first.modelHistoryState, second.modelHistoryState);
  // Read-only budget construction for a different model never changes the canonical log.
  const backup = structuredClone(messages);
  await estimateCurrentInput({ dataDir: dir, fullModelKey: `${provider.id}:other-model`, messages });
  assert.deepEqual(messages, backup);
  await send(model);
  assert.equal(requests[2].messages[1].reasoning_content, 'plan');
  await send('other-model');
  assert.equal(requests[3].messages[1].content, 'plan');
  assert.equal(requests[3].messages[1].reasoning_content, undefined);
  assert.equal(requests[3].messages[1].tool_calls[0].id, 't1');
  assert.deepEqual(messages, backup);
  const reloaded = JSON.parse(JSON.stringify(messages)) as ContextMessage[];
  const replay = mapProviderMessages(reloaded, new Map(), { baseUrl: 'http://localhost:8080/v1', model,
    modelHistoryState: first.modelHistoryState });
  assert.equal(replay[1].reasoning_content, 'plan');
  await patchProvider(dir, provider.id, { generationDefaults: { temperature: .4 } });
  await send(model);
  assert.equal(requests[4].messages[1].content, 'plan');
  assert.equal(requests[4].messages[1].reasoning_content, undefined);
});

for (const [field, stream] of [['reasoning', false], ['thinking', true]] as const) {
  test(`generic Chat replay preserves the actual ${field} field after tools and reload`, async t => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-observed-reasoning-'));
    t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
    const model = 'opaque-model-alias';
    const provider = await createProvider(dataDir, { baseUrl: 'http://localhost:8080/v1', models: [model] });
    const messages: ContextMessage[] = [{ role: 'user', content: 'Use the tool' }];
    const requests: Record<string, any>[] = [];
    const toolCall = { id: 'read-1', type: 'function', function: { name: 'read_file', arguments: '{}' } };
    t.mock.method(globalThis, 'fetch', async (_url, init) => {
      requests.push(JSON.parse(String(init?.body)));
      if (requests.length > 1) return Response.json({ choices: [{ message: { content: 'done' }, finish_reason: 'stop' }] });
      const output = { content: null, reasoning_content: '', [field]: 'inspect file', tool_calls: [toolCall] };
      return stream ? new Response(`data: ${JSON.stringify({ choices: [{
        delta: { ...output, tool_calls: [{ index: 0, ...toolCall }] }, finish_reason: 'tool_calls',
      }] })}\n\ndata: [DONE]\n\n`) : Response.json({ choices: [{ message: output, finish_reason: 'tool_calls' }] });
    });
    const params = { dataDir, fullModelKey: `${provider.id}:${model}`,
      tools: [{ name: 'read_file', description: 'Read file', parameters: { type: 'object' } }] };
    const chunks: string[] = [];
    const reply = await callLLM({ ...params, messages,
      ...(stream ? { onChunk: () => {}, onReasoning: (chunk: string) => chunks.push(chunk) } : {}),
    });
    assert.equal(reply.reasoningContent, 'inspect file');
    if (stream) assert.deepEqual(chunks, ['inspect file']);
    assert.equal(reply.modelHistoryState?.reasoningField, field);
    messages.push(createAssistantContextMessage(reply.content, reply.toolCalls, reply.reasoningContent,
      reply.reasoningEnvelope, reply.modelHistoryState), { role: 'tool', toolCallId: toolCall.id, content: 'file read' });
    await callLLM({ ...params, messages: JSON.parse(JSON.stringify(messages)) as ContextMessage[] });
    assert.deepEqual(requests[1].messages[1], { role: 'assistant', content: null, [field]: 'inspect file', tool_calls: [toolCall] });
    assert.equal(requests[1].messages[2].tool_call_id, toolCall.id);
  });
}

for (const mode of ['native', 'text'] as const) test(`${mode} tool loop retains per-response reasoning ownership in canonical history`, async () => {
  const messages: ContextMessage[] = [{ role: 'user', content: 'inspect' }];
  const state = selectHistoryState(messages, a);
  let calls = 0;
  const llm = { async call(context: ContextMessage[]) {
    calls++;
    if (calls === 2) {
      const previous = context.find(message => message.role === 'assistant');
      assert.deepEqual(previous?.modelHistoryState, state);
      assert.equal(previous?.reasoningContent, 'inspect before acting');
    }
    return { content: calls === 1 ? mode === 'text' ? '{"type":"tool_call","name":"read","arguments":{}}' : '' : 'done',
      reasoningContent: calls === 1 ? 'inspect before acting' : 'complete', modelHistoryState: state,
      finishReason: calls === 1 && mode === 'native' ? 'tool_calls' as const : 'stop' as const,
      ...(calls === 1 && mode === 'native' ? { toolCalls: [{ id: 't1', name: 'read', arguments: '{}' }] } : {}) };
  } };
  const params = { messages, llm, tools: { call: async () => 'result' }, toolDefs: [], retainFinalContext: true };
  await (mode === 'native' ? runReActLoopNative(params) : runReActLoop(params));
  assert.equal(calls, 2);
  assert.equal(messages.filter(message => message.role === 'assistant').length, 2);
  assert.ok(messages.filter(message => message.role === 'assistant').every(message => message.modelHistoryState?.chainId === state.chainId));
});

test('cross-provider text-tool history is restored before thinking becomes compatible text', () => {
  const stateA = selectHistoryState([], a);
  const messages: ContextMessage[] = [createAssistantContextMessage('{"type":"tool_call","name":"read","arguments":{}}',
    undefined, 'old plan', { field: 'anthropic_thinking', value: [{ type: 'thinking', thinking: 'old plan', signature: 'foreign' }] }, stateA),
    { role: 'user', content: '{"type":"tool_result","name":"read","content":"file","ok":true}' }];
  const stateB = selectHistoryState(messages, b);
  const request = buildAnthropicRequest({ baseUrl: 'https://example.invalid/v1', model: b.model,
    messages, modelHistoryState: stateB, tools: [{ name: 'read', description: 'read', parameters: {} }],
    stream: false, maxTokens: 100 });
  assert.ok(!JSON.stringify(request.body).includes('foreign'));
  assert.equal(request.body.messages[0].content[0].text, 'old plan');
  assert.equal(request.body.messages[0].content[1].type, 'tool_use');
  assert.equal(request.body.messages[1].content[0].type, 'tool_result');
});

test('failed requests and cancelled-before-send attempts never rewrite canonical ownership', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-failed-switch-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const provider = await createProvider(dir, { baseUrl: 'http://localhost:8080/v1', models: ['glm-5-local', 'B'] });
  const saved = await findProvider(dir, provider.id);
  const state = selectHistoryState([], { providerId: provider.id, model: 'glm-5-local', revision: modelHistoryRevision(saved, 'glm-5-local') });
  const messages = [createAssistantContextMessage('A', undefined, 'A thought', undefined, state)];
  const original = structuredClone(messages);
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response('{"error":{"message":"rejected"}}', { status: 400 }); };
  await assert.rejects(callLLM({ dataDir: dir, fullModelKey: `${provider.id}:B`, messages }));
  assert.equal(calls, 1);
  assert.deepEqual(messages, original);
  const abort = new AbortController(); abort.abort();
  await assert.rejects(callLLM({ dataDir: dir, fullModelKey: `${provider.id}:B`, messages, signal: abort.signal }));
  assert.equal(calls, 1);
  assert.deepEqual(messages, original);
});

test('legacy version adoption does not invalidate unchanged requests on label-only saves', () => {
  const previous = { id: 'legacy', baseUrl: 'http://localhost/v1', models: ['glm-5-local'] };
  const revision = modelHistoryRevision(previous, 'glm-5-local');
  const next = { ...previous, label: 'new name' };
  updateProviderRevisions(previous, next);
  assert.equal(modelHistoryRevision(next, 'glm-5-local'), revision);
});
