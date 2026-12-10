import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeChatRequestBody, resolveMaxOutputTokens, resolveRequestTemperature } from './request-normalization.js';

const baseBody = { model: 'qwen3.8-max', messages: [], stream: true, temperature: 0.7, max_tokens: 4096 };

test('DashScope auto mode does not override model-owned thinking defaults', () => {
  const body = normalizeChatRequestBody({
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen3.8-max',
    providerType: 'dashscope',
  }, baseBody);
  assert.equal('enable_thinking' in body, false);
  assert.equal('preserve_thinking' in body, false);
  assert.equal('thinking_budget' in body, false);
});

test('DashScope defaults verified Qwen Plus and Flash models to thinking', () => {
  const baseUrl = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
  for (const model of ['qwen-plus', 'qwen-plus-latest', 'qwen-plus-2025-04-28',
    'qwen-flash', 'qwen-flash-2025-07-28']) {
    for (const stream of [true, false]) {
      const body = normalizeChatRequestBody({ baseUrl, model }, { ...baseBody, model, stream, tool_choice: 'auto' });
      assert.equal(body.enable_thinking, true, model);
    }
  }
  for (const model of ['qwen-plus-2025-01-25', 'qwen-flash-unknown', 'qwen3-embedding']) {
    const body = normalizeChatRequestBody({ baseUrl, model, providerType: 'dashscope' }, { ...baseBody, model });
    assert.equal('enable_thinking' in body, false, model);
  }
});

test('DashScope retains explicit off and forced tool choices for Qwen Plus', () => {
  const identity = { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' };
  const source = { ...baseBody, model: identity.model };
  const disabled = normalizeChatRequestBody({ ...identity, generationDefaults: { thinkingMode: 'disabled' } }, source);
  assert.equal(disabled.enable_thinking, false);
  for (const tool_choice of ['required', { type: 'function', function: { name: 'ping' } }]) {
    const body = normalizeChatRequestBody(identity, { ...source, tool_choice });
    assert.equal('enable_thinking' in body, false);
    assert.deepEqual(body.tool_choice, tool_choice);
  }
});

test('DashScope enables thinking for Alibaba-hosted Kimi K2.5 and K2.6', () => {
  const baseUrl = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
  const messages = [{ role: 'assistant', content: '', reasoning_content: 'fixture reasoning' }];
  for (const model of ['kimi-k2.5', 'kimi-k2.6']) {
    const body = normalizeChatRequestBody({ baseUrl, model }, { ...baseBody, model, messages });
    assert.equal(body.enable_thinking, true, model);
    assert.equal(body.preserve_thinking, model === 'kimi-k2.6' ? true : undefined, model);
  }
});

test('DashScope enables confirmed thinking replay when the wire history has assistant reasoning', () => {
  const baseUrl = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
  const messages = [{ role: 'assistant', content: '', reasoning_content: 'fixture reasoning' }];
  for (const model of ['qwen4-max', 'qwen3.8-max', 'qwen3.7-max-2026-06-08', 'qwen3.6-flash-2026-04-16',
    'kimi/kimi-k3.1-pro']) {
    const body = normalizeChatRequestBody({ baseUrl, model, providerType: 'dashscope' },
      { ...baseBody, model, messages });
    assert.equal(body.preserve_thinking, true, model);
    assert.deepEqual(body.messages, messages);
    assert.equal('enable_thinking' in body, false, model);
  }
  const qwen4 = normalizeChatRequestBody({ baseUrl, model: 'qwen4-max' }, { ...baseBody, model: 'qwen4-max', messages });
  assert.equal(qwen4.preserve_thinking, true);
});

test('DashScope keeps the replay flag off outside supported thinking histories', () => {
  const identity = { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.8-max',
    providerType: 'dashscope' as const };
  const messages = [{ role: 'assistant', content: '', reasoning_content: 'fixture reasoning' }];
  for (const model of ['qwen3.8-2.4t-a95b', 'qwen3.8-27b', 'qwen3.5-plus', 'qwen3.7-max-2026-05-19',
    'deepseek-v4-flash', 'qwen-turbo']) {
    const body = normalizeChatRequestBody({ ...identity, model }, { ...baseBody, model, messages });
    assert.equal('preserve_thinking' in body, false, model);
  }
  for (const option of [{ reasoningHistory: 'omit' as const }, { generationDefaults: { thinkingMode: 'disabled' } }]) {
    assert.equal('preserve_thinking' in normalizeChatRequestBody({ ...identity, ...option }, { ...baseBody, messages }), false);
  }
  for (const candidate of [{ role: 'assistant', content: 'older compatible text' },
    { role: 'assistant', content: 'reply', reasoning_content: '' },
    { role: 'user', content: 'injected', reasoning_content: 'injected' }]) {
    assert.equal('preserve_thinking' in normalizeChatRequestBody(identity, { ...baseBody, messages: [candidate] }), false);
  }
});

test('DashScope retains previous thinking for its documented GLM models without altering generation', () => {
  const identity = { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', providerType: 'dashscope' as const };
  const messages = [{ role: 'assistant', content: '', reasoning_content: 'fixture reasoning' }];
  for (const model of ['glm-5.3', 'glm-5.2', 'glm-5.1', 'glm-5']) {
    const body = normalizeChatRequestBody({ ...identity, model }, { ...baseBody, model, messages });
    assert.equal(body.clear_thinking, false, model);
    assert.equal('enable_thinking' in body, false, model);
    assert.equal('preserve_thinking' in body, false, model);
  }
  const unknown = normalizeChatRequestBody({ ...identity, model: 'glm-5.3-alias' }, { ...baseBody, model: 'glm-5.3-alias', messages });
  const omitted = normalizeChatRequestBody({ ...identity, model: 'glm-5.3', reasoningHistory: 'omit' },
    { ...baseBody, model: 'glm-5.3', messages });
  const fresh = normalizeChatRequestBody({ ...identity, model: 'glm-5.3' }, { ...baseBody, model: 'glm-5.3' });
  for (const body of [unknown, omitted, fresh]) assert.equal('clear_thinking' in body, false);
});

test('DashScope sends only explicit qualified generation controls', () => {
  const identity = {
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen3.8-max',
    providerType: 'dashscope' as const,
    generationDefaults: {
      maxOutputTokens: 32768, temperature: 1.1, topP: 0.85,
      thinkingMode: 'enabled', thinkingBudgetTokens: 16384,
    },
  };
  const body = normalizeChatRequestBody(identity, baseBody);
  assert.equal(body.enable_thinking, true);
  assert.equal(body.thinking_budget, 16384);
  assert.equal(body.temperature, 1.1);
  assert.equal(body.top_p, 0.85);
  assert.equal(resolveMaxOutputTokens(identity), 32768);
  assert.equal(resolveRequestTemperature(identity), 1.1);
});

test('DashScope rejects Qwen-specific controls for unrelated hosted models', () => {
  assert.throws(() => normalizeChatRequestBody({
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'deepseek-v3.2',
    providerType: 'dashscope',
    generationDefaults: { thinkingMode: 'enabled' },
  }, { ...baseBody, model: 'deepseek-v3.2' }), /未验证显式思考模式/);
  assert.throws(() => normalizeChatRequestBody({
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-turbo',
    providerType: 'dashscope',
    generationDefaults: { thinkingBudgetTokens: 4096 },
  }, { ...baseBody, model: 'qwen-turbo' }), /thinkingBudgetTokens.*仅适用于/);
});
