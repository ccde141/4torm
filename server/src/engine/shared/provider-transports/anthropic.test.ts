import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildAnthropicRequest,
  createAnthropicStreamAccumulator,
  parseAnthropicResponse,
} from './anthropic.js';
import type { ContextMessage } from '../types.js';
import { parseAnthropicUsage } from './anthropic-usage.js';

const generationInput = {
  baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-6', stream: false,
  messages: [{ role: 'user', content: 'Hello' }] as ContextMessage[], maxTokens: 8192, temperature: 0.7,
};

test('official Claude models requiring opt-in use adaptive thinking and keep the output budget', () => {
  for (const model of ['claude-opus-4-6', 'claude-opus-4-7', 'claude-opus-4-8', 'claude-sonnet-4-6']) {
    const { body } = buildAnthropicRequest({ ...generationInput, model });
    assert.deepEqual(body.thinking, { type: 'adaptive', display: 'summarized' }, model);
    assert.equal(body.temperature, undefined, model);
    assert.equal(body.max_tokens, 8192, model);
  }
  for (const input of [{ model: 'claude-sonnet-4-5' }, { baseUrl: 'https://anthropic-compatible.example/v1' }]) {
    const { body } = buildAnthropicRequest({ ...generationInput, ...input });
    assert.equal(body.thinking, undefined);
    assert.equal(body.temperature, 0.7);
  }
});

test('Anthropic opt-in preserves written thinking and sampling parameters', () => {
  const disabled = buildAnthropicRequest({ ...generationInput,
    customRequestParameters: { thinking: { type: 'disabled' }, temperature: 0.2, max_tokens: 512 },
  }).body;
  assert.deepEqual(disabled.thinking, { type: 'disabled' });
  assert.equal(disabled.temperature, 0.2);
  assert.equal(disabled.max_tokens, 512);

  const sampling = buildAnthropicRequest({ ...generationInput,
    customRequestParameters: { top_k: 10 },
  }).body;
  assert.equal(sampling.thinking, undefined);
  assert.equal(sampling.top_k, 10);

  const adaptive = buildAnthropicRequest({ ...generationInput,
    customRequestParameters: { top_p: 0.98, output_config: { effort: 'low' } },
  }).body;
  assert.deepEqual(adaptive.thinking, { type: 'adaptive', display: 'summarized' });
  assert.equal(adaptive.top_p, 0.98);
  assert.deepEqual(adaptive.output_config, { effort: 'low' });
});

test('Anthropic body-only requests keep their small budget without enabling adaptive thinking', () => {
  const { body } = buildAnthropicRequest({ ...generationInput, model: 'claude-opus-4-8',
    maxTokens: 64, preferBody: true,
  });
  assert.equal(body.thinking, undefined);
  assert.equal(body.temperature, undefined);
  assert.equal(body.max_tokens, 64);
});

test('Anthropic request preserves canonical history while ordering references, system and tool pairs', () => {
  const messages: ContextMessage[] = [
    { role: 'system', content: 'You are precise.' },
    { role: 'user', origin: 'human', content: 'Inspect this.' },
    { role: 'user', origin: 'framework', placement: 'before-human', content: 'Reference memory' },
    { role: 'assistant', content: '',
      toolCalls: [{ id: 'toolu_1', name: 'read_file', arguments: '{"path":"a.txt"}' }] },
    { role: 'tool', toolCallId: 'toolu_1', content: 'hello' },
  ];
  const saved = structuredClone(messages);
  const request = buildAnthropicRequest({
    baseUrl: 'https://api.anthropic.com/v1',
    apiKey: 'secret',
    model: 'claude-sonnet-4-5',
    stream: false,
    maxTokens: 2048,
    temperature: 0.4,
    messages,
    tools: [{
      name: 'read_file', description: 'Read a file',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    }],
  });

  assert.equal(request.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(request.headers['x-api-key'], 'secret');
  assert.equal(request.headers['anthropic-version'], '2023-06-01');
  assert.equal(request.body.system, 'You are precise.');
  assert.deepEqual(messages, saved);
  assert.deepEqual(request.body.messages[0], { role: 'user', content: [
    { type: 'text', text: 'Reference memory' }, { type: 'text', text: 'Inspect this.' }] });
  assert.deepEqual(request.body.tools, [{
    name: 'read_file', description: 'Read a file',
    input_schema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  }]);
  assert.deepEqual(request.body.messages[1], {
    role: 'assistant',
    content: [{ type: 'tool_use', id: 'toolu_1', name: 'read_file', input: { path: 'a.txt' } }],
  });
  assert.deepEqual(request.body.messages[2], {
    role: 'user',
    content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'hello' }],
  });
});

test('Anthropic native request restores prior text tool calls and results', () => {
  const request = buildAnthropicRequest({
    baseUrl: 'https://api.anthropic.com/v1', model: 'claude',
    stream: false, maxTokens: 1024,
    messages: [
      { role: 'user', content: 'Inspect both files.' },
      { role: 'assistant', content: '{"type":"tool_call","name":"read_file","arguments":{"path":"a.txt"}}' },
      { role: 'user', content: '{"type":"tool_result","name":"read_file","ok":true,"content":"A"}' },
      { role: 'assistant', content: '{"type":"tool_call","name":"read_file","arguments":{"path":"b.txt"}}' },
      { role: 'user', content: '{"type":"tool_result","name":"read_file","ok":true,"content":"B"}' },
    ],
    tools: [{ name: 'read_file', description: 'Read a file', parameters: {
      type: 'object', properties: { path: { type: 'string' } }, required: ['path'],
    } }],
  });

  assert.deepEqual(request.body.messages.slice(1), [
    { role: 'assistant', content: [{ type: 'tool_use', id: 'text-history-1', name: 'read_file', input: { path: 'a.txt' } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'text-history-1', content: 'A' }] },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'text-history-3', name: 'read_file', input: { path: 'b.txt' } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'text-history-3', content: 'B' }] },
  ]);
});

test('Anthropic native request preserves a failed text tool result', () => {
  const request = buildAnthropicRequest({
    baseUrl: 'https://api.anthropic.com/v1', model: 'claude',
    stream: false, maxTokens: 1024,
    messages: [
      { role: 'assistant', content: '{"type":"tool_call","name":"read_file","arguments":{}}' },
      { role: 'user', content: '{"type":"tool_result","name":"read_file","ok":false,"content":"permission denied"}' },
    ],
    tools: [{ name: 'read_file', description: '', parameters: { type: 'object', properties: {} } }],
  });

  assert.deepEqual(request.body.messages[1], {
    role: 'user', content: [{ type: 'tool_result', tool_use_id: 'text-history-0',
      content: 'permission denied', is_error: true }],
  });
});

test('Anthropic native request marks an explicit native tool failure as is_error', () => {
  const request = buildAnthropicRequest({
    baseUrl: 'https://api.anthropic.com/v1', model: 'claude',
    stream: false, maxTokens: 1024,
    messages: [
      { role: 'assistant', content: '', toolCalls: [
        { id: 'failed', name: 'inspect', arguments: '{}' },
      ] },
      { role: 'tool', toolCallId: 'failed', content: 'permission denied', toolOk: false },
    ],
    tools: [{ name: 'inspect', description: '', parameters: { type: 'object', properties: {} } }],
  });

  assert.deepEqual(request.body.messages[1], {
    role: 'user', content: [{ type: 'tool_result', tool_use_id: 'failed',
      content: 'permission denied', is_error: true }],
  });
});

test('Anthropic text request encodes prior native tool calls and results', () => {
  const request = buildAnthropicRequest({
    baseUrl: 'https://api.anthropic.com/v1', model: 'claude',
    stream: false, maxTokens: 1024,
    messages: [
      { role: 'user', content: 'Inspect the file.' },
      { role: 'assistant', content: '', toolCalls: [
        { id: 'call-1', name: 'read_file', arguments: '{"path":"a.txt"}' },
      ] },
      { role: 'tool', toolCallId: 'call-1', content: 'A' },
      { role: 'user', content: 'What next?' },
    ],
  });

  assert.equal(request.body.tools, undefined);
  assert.deepEqual(request.body.messages, [
    { role: 'user', content: [{ type: 'text', text: 'Inspect the file.' }] },
    { role: 'assistant', content: [{ type: 'text', text: '{"type":"tool_call","name":"read_file","arguments":{"path":"a.txt"}}' }] },
    { role: 'user', content: [
      { type: 'text', text: '{"type":"tool_result","name":"read_file","ok":true,"content":"A"}' },
      { type: 'text', text: 'What next?' },
    ] },
  ]);
});

test('Anthropic request respects explicit headers without losing protocol defaults', () => {
  const request = buildAnthropicRequest({
    baseUrl: 'https://proxy.example/v1/messages',
    apiKey: '',
    customHeaders: { Authorization: 'Bearer proxy', 'anthropic-version': '2024-01-01' },
    model: 'claude', stream: true, maxTokens: 1024,
    messages: [{ role: 'user', content: 'hello' }],
  });

  assert.equal(request.url, 'https://proxy.example/v1/messages');
  assert.equal(new Headers(request.headers).get('authorization'), 'Bearer proxy');
  assert.equal(request.headers['anthropic-version'], '2024-01-01');
  assert.equal(request.body.stream, true);
});

test('Anthropic request converts user images to base64 source blocks', () => {
  const request = buildAnthropicRequest({
    baseUrl: 'https://api.anthropic.com/v1', model: 'claude',
    stream: false, maxTokens: 1024,
    messages: [{
      role: 'user', content: '描述图片',
      images: [{
        id: 'image-1', name: 'screen.png', mimeType: 'image/png',
        dataUrl: 'data:image/png;base64,AAAA',
      }],
    }],
  });

  assert.deepEqual(request.body.messages, [{
    role: 'user',
    content: [
      { type: 'text', text: '描述图片' },
      { type: 'text', text: '图片身份 {"name":"screen.png","image_id":"image-1"}。此标识对应紧随其后的图片。向用户描述图片时，请原样使用 name（含扩展名）。image_id 用于工具参数和结构化引用。' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
    ],
  }]);
});

test('Anthropic response normalizes text, thinking, tools, usage and finish reason', () => {
  const result = parseAnthropicResponse({
    content: [
      { type: 'thinking', thinking: 'check', signature: 'signed-thinking' },
      { type: 'redacted_thinking', data: 'opaque-thinking' },
      { type: 'text', text: 'I will inspect it.' },
      { type: 'tool_use', id: 'toolu_2', name: 'read_file', input: { path: 'a.txt' } },
    ],
    stop_reason: 'tool_use',
    usage: { input_tokens: 12, cache_read_input_tokens: 100000, cache_creation_input_tokens: 2000, output_tokens: 8 },
  }, new Map());

  assert.equal(result.content, 'I will inspect it.');
  assert.equal(result.reasoningContent, 'check');
  assert.deepEqual(result.reasoningEnvelope, {
    field: 'anthropic_thinking',
    value: [
      { type: 'thinking', thinking: 'check', signature: 'signed-thinking' },
      { type: 'redacted_thinking', data: 'opaque-thinking' },
    ],
  });
  assert.equal(result.finishReason, 'tool_calls');
  assert.deepEqual(result.toolCalls, [
    { id: 'toolu_2', name: 'read_file', arguments: '{"path":"a.txt"}' },
  ]);
  assert.deepEqual(result.usage, { promptTokens: 102012, completionTokens: 8, totalTokens: 102020 });
  assert.equal(result.usageComplete, true);
  assert.deepEqual(parseAnthropicUsage({ input_tokens: 0, output_tokens: 0 }), {
    usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 }, usageComplete: true });
  assert.equal(parseAnthropicUsage({ input_tokens: 1, output_tokens: 2, cache_read_input_tokens: -1 }).usageComplete, false);
  assert.equal(parseAnthropicUsage({ input_tokens: 1 }).usageComplete, false);
});

test('Anthropic stream accumulator keeps tool JSON fragments separate from text', () => {
  const chunks: string[] = [];
  const thoughts: string[] = [];
  const stream = createAnthropicStreamAccumulator(new Map(), chunks.push.bind(chunks), thoughts.push.bind(thoughts));
  stream.push({ type: 'message_start', message: { usage: { input_tokens: 5 } } });
  stream.push({ type: 'content_block_start', index: 0, content_block: { type: 'text' } });
  stream.push({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'done' } });
  stream.push({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_3', name: 'write_file' } });
  stream.push({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"path":' } });
  stream.push({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '"b.txt"}' } });
  stream.push({ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 7 } });

  assert.deepEqual(chunks, ['done']);
  assert.deepEqual(stream.finish(), {
    content: 'done',
    reasoningContent: undefined,
    finishReason: 'tool_calls',
    usage: { promptTokens: 5, completionTokens: 7, totalTokens: 12 },
    usageComplete: true,
    toolCalls: [{ id: 'toolu_3', name: 'write_file', arguments: '{"path":"b.txt"}' }],
  });
});

test('Anthropic stream accumulator preserves signed thinking for replay', () => {
  const stream = createAnthropicStreamAccumulator(new Map(), () => {}, () => {});
  stream.push({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } });
  stream.push({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'inspect' } });
  stream.push({ type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'signed' } });
  stream.push({ type: 'content_block_start', index: 1, content_block: { type: 'redacted_thinking', data: 'opaque' } });

  assert.deepEqual(stream.finish().reasoningEnvelope, {
    field: 'anthropic_thinking',
    value: [
      { type: 'thinking', thinking: 'inspect', signature: 'signed' },
      { type: 'redacted_thinking', data: 'opaque' },
    ],
  });
});

test('Anthropic request replays thinking blocks before assistant tools', () => {
  const request = buildAnthropicRequest({
    baseUrl: 'https://api.anthropic.com/v1', model: 'claude', stream: false, maxTokens: 1024,
    tools: [{ name: 'read_file', description: 'Read a file' }],
    messages: [{
      role: 'assistant', content: '',
      reasoningEnvelope: {
        field: 'anthropic_thinking',
        value: [{ type: 'thinking', thinking: 'inspect', signature: 'signed' }],
      },
      toolCalls: [{ id: 'toolu_4', name: 'read_file', arguments: '{}' }],
    }, { role: 'tool', toolCallId: 'toolu_4', content: 'file body' }],
  });

  assert.deepEqual(request.body.messages, [{
    role: 'assistant',
    content: [
      { type: 'thinking', thinking: 'inspect', signature: 'signed' },
      { type: 'tool_use', id: 'toolu_4', name: 'read_file', input: {} },
    ],
  }, {
    role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_4', content: 'file body' }],
  }]);
});
