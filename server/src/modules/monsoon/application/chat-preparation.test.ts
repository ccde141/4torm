import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { FrameworkError } from '../../../engine/shared/framework-error.js';
import type { LoadedAgent } from '../../../engine/shared/agent-loader.js';
import type { MonsoonTurn, MonsoonTurnSpec } from '../runtime/turn-contract.js';
import { SessionRunner } from '../../../engine/conversation/session-runner.js';
import type { MonsoonEvent } from '../runtime/turn-contract.js';
import {
  MonsoonChatPreparation, type MonsoonChatPorts, type MonsoonChatRuntimePort,
} from './chat-preparation.js';

const agent: LoadedAgent = {
  id: 'agent-a', name: 'Agent A', model: 'provider:model-a', rolePrompt: 'role',
  temperature: 0.4, tools: [], toolMode: 'selected', skills: [], workspace: 'workspace-a',
  sandboxLevel: 'project', promptProfile: 'creative',
};

function runner(busy = false): MonsoonTurn {
  return {
    isBusy: () => busy, isSuspended: () => false, getAgentId: () => 'agent-a',
    getModel: () => 'provider:model-a', getInputRuntime: () => null, abort: () => {},
  } as unknown as MonsoonTurn;
}

function runtimePort(value: MonsoonTurn, events: string[]): MonsoonChatRuntimePort {
  return {
    prepare: async () => { events.push('prepare'); return value; },
    releasePreparation: () => { events.push('release'); },
  };
}

function ports(events: string[]): MonsoonChatPorts {
  return {
    loadAgent: async () => { events.push('agent'); return agent; },
    resolveNativeMode: async () => { events.push('native'); return { native: true }; },
    compileContext: async request => {
      events.push('context');
      return {
        systemPrompt: 'SYSTEM',
        chatMessages: [
          { role: 'system', content: 'SYSTEM' },
          ...request.input.messages.map(message => ({
            role: message.role as 'user', content: message.content,
            toolCalls: message.toolCalls, toolCallId: message.toolCallId,
          })),
        ],
      };
    },
  };
}

test('季风准备层先占用执行权，再通过上下文端口装配本轮', async () => {
  const events: string[] = [];
  let runnerOptions: MonsoonTurnSpec | undefined;
  const runtime = runtimePort(runner(), events);
  runtime.prepare = async (_sessionId, options) => {
    events.push('prepare'); runnerOptions = options; return runner();
  };
  const service = new MonsoonChatPreparation('C:/data', runtime, ports(events));
  const result = await service.prepare({
    sessionId: 'session-a', agentId: 'agent-a', model: 'provider:model-b', inputRunId: 'run-a',
    messages: [
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'call-a', name: 'read_file', arguments: '{}' }] },
      { role: 'tool', content: 'done', toolCallId: 'call-a' },
    ],
  });

  assert.deepEqual(events, ['agent', 'native', 'prepare', 'context']);
  assert.equal(result.systemPrompt, 'SYSTEM');
  assert.equal(result.effectiveModel, 'provider:model-b');
  assert.equal(result.chatMessages[2]?.toolCalls?.[0]?.id, 'call-a');
  assert.equal(result.chatMessages[3]?.toolCallId, 'call-a');
  assert.equal(runnerOptions?.agentId, 'agent-a');
  assert.equal(runnerOptions?.native, true);
  assert.equal(runnerOptions?.promptProfile, 'creative');
});

test('季风上下文装配失败会释放已占用的运行时', async () => {
  const events: string[] = [];
  const dependencies = ports(events);
  dependencies.compileContext = async () => { events.push('context'); throw new Error('prompt failed'); };
  const service = new MonsoonChatPreparation('C:/data', runtimePort(runner(), events), dependencies);

  await assert.rejects(() => service.prepare({
    sessionId: 'session-a', agentId: 'agent-a', inputRunId: 'run-a', messages: [{ role: 'user', content: 'hello' }],
  }), /prompt failed/);
  assert.deepEqual(events, ['agent', 'native', 'prepare', 'context', 'release']);
});

test('已占用的季风会话在上下文装配前返回冲突且不清理现有执行', async () => {
  const events: string[] = [];
  const runtime = runtimePort(runner(true), events);
  runtime.prepare = async () => { events.push('prepare'); throw new FrameworkError({
    code: 'MONSOON_SESSION_BUSY', kind: 'conflict', message: '会话正在执行中',
    source: 'monsoon.runtime', retryable: false,
  }); };
  const service = new MonsoonChatPreparation('C:/data', runtime, ports(events));

  await assert.rejects(() => service.prepare({
    sessionId: 'session-a', agentId: 'agent-a', inputRunId: 'run-a', messages: [{ role: 'user', content: 'hello' }],
  }), (error: unknown) => error instanceof FrameworkError
    && error.data.code === 'MONSOON_SESSION_BUSY');
  assert.deepEqual(events, ['agent', 'native', 'prepare']);
});

test('saved browser turns share the active context with the input estimate', async () => {
  const events: string[] = [];
  const service = new MonsoonChatPreparation('C:/data', runtimePort(runner(), events), ports(events));
  const timestamp = '2026-11-15T00:00:00.000Z';
  const input = { sessionId: 'session-a', agentId: 'agent-a', inputRunId: 'run-a',
    messages: [{ role: 'system', content: 'stale summary' }, { role: 'user', content: 'latest question' }] };
  const saved = { id: input.sessionId, agentId: input.agentId, historyRevision: 2, messages: [
    { id: 'original', role: 'user' as const, content: 'corrected original', timestamp },
    { id: 'marker', role: 'system' as const, type: 'compact-marker', content: 'stale summary', historyRevision: 1, timestamp },
    { id: 'latest', role: 'user' as const, content: 'latest question', timestamp },
    { id: 'run-a', role: 'assistant' as const, content: '', runCommitted: false, timestamp },
  ] };
  const result = await service.prepare(input, async () => saved);
  assert.deepEqual(result.chatMessages.map(message => message.content), ['SYSTEM', 'corrected original', 'latest question']);
});

test('季风将图片省略作为轮次事件交付，模型只收到入选图片', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'monsoon-image-turn-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  await fs.writeFile(path.join(dataDir, 'providers.json'), JSON.stringify({ providers: [{
    id: 'provider', baseUrl: 'http://127.0.0.1:9/v1', models: ['model-a'],
  }] }));
  const imageRefs = ['a', 'b', 'c'].map(id => ({ id, name: `${id}.png`, mimeType: 'image/png' as const, size: 10 }));
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    const parts = body.messages.at(-1).content;
    if (++attempts === 1) {
      assert.equal(parts.filter((part: { type: string }) => part.type === 'image_url').length, 3);
      return Response.json({ error: { message: 'at most 2 images allowed' } }, { status: 400 });
    }
    assert.equal(parts.filter((part: { type: string }) => part.type === 'image_url').length, 2);
    assert.equal(parts[0].text, '查看这些图');
    assert.doesNotMatch(JSON.stringify(parts), /c\.png|未送入/);
    return new Response('data: {"choices":[{"delta":{"content":"已查看"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  const dependencies = ports([]);
  dependencies.compileContext = async request => ({ systemPrompt: 'SYSTEM', chatMessages: [
    { role: 'system', content: 'SYSTEM' }, { role: 'user', content: request.input.messages[0].content,
      images: imageRefs.map(ref => ({ ...ref, dataUrl: `data:image/png;base64,${Buffer.from(ref.id).toString('base64')}` })) },
  ] });
  const service = new MonsoonChatPreparation(dataDir, {
    prepare: async (_id, spec) => new SessionRunner(spec), releasePreparation: () => {},
  }, dependencies);
  const { runner: active, chatMessages, systemPrompt } = await service.prepare({
    sessionId: 'session-a', agentId: 'agent-a', inputRunId: 'run-a', sourceMessageId: 'message-1',
    messages: [{ role: 'user', messageId: 'message-1', content: '查看这些图', images: imageRefs }],
  });
  const events: MonsoonEvent[] = [];
  const output = await active.chat(systemPrompt, chatMessages, event => events.push(event), 'run-a');
  assert.equal(output.content, '已查看');
  assert.equal(attempts, 2);
  assert.deepEqual(events.filter(event => event.type === 'image-omission'), [
    { type: 'image-omission', sourceMessageId: 'message-1', included: 2, omitted: 1 },
  ]);
  assert.equal(chatMessages[1].images?.length, 3);
});
