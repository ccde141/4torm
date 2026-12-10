import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { prependSystemPrompt } from '../../../engine/conversation/context-messages.js';
import { buildConversationSystemPrompt } from '../../../engine/conversation/prompt-builder.js';
import { SessionRunner } from '../../../engine/conversation/session-runner.js';
import type { LoadedAgent } from '../../../engine/shared/agent-loader.js';
import { compileModelMessages } from '../../../engine/shared/model-request/compile.js';
import { formatTextToolCall } from '../../../engine/shared/text-tool-protocol.js';
import { loadAgentToolDefs } from '../../../engine/shared/tool-defs-loader.js';
import type { ContextMessage } from '../../../engine/shared/types.js';
import { MonsoonChatPreparation } from '../application/chat-preparation.js';
import { FileMonsoonSessionRepository } from '../infrastructure/session-repository.js';
import { createMonsoonChatPorts, type ContextDependencies } from './chat-context-adapter.js';

const agent: LoadedAgent = {
  id: 'agent-a', name: 'Agent A', model: 'provider:model-a', rolePrompt: 'role',
  temperature: 0.4, tools: [], toolMode: 'selected', skills: [], workspace: 'workspace-a',
  sandboxLevel: 'project', promptProfile: 'balanced',
};

test('季风上下文适配器保留历史元数据、缺图事实并禁用旧 delegate', async () => {
  let promptOptions: Record<string, unknown> | undefined;
  const dependencies: ContextDependencies = {
    loadToolDefs: async () => [],
    loadCollaborationTools: async () => [{
      name: 'create_collaboration', description: '创建协作组', parameters: { type: 'object' },
    }],
    teamTools: () => [],
    buildPrompt: async options => { promptOptions = options; return 'SYSTEM'; },
    resolveImages: async () => ({ images: [], missing: [
      { id: 'lost', name: 'lost.png', mimeType: 'image/png', size: 12 },
    ] }),
    prependPrompt: (prompt, history) => [{ role: 'system', content: prompt }, ...history],
  };
  const ports = createMonsoonChatPorts(dependencies);
  const context = await ports.compileContext({
    dataDir: 'C:/data', agent, native: true,
    input: { sessionId: 'session-a', agentId: 'agent-a', messages: [
      { role: 'user', content: '看看图片', images: [
        { id: 'lost', name: 'lost.png', mimeType: 'image/png', size: 12 },
      ] },
      { role: 'assistant', content: '', toolCalls: [
        { id: 'call-a', name: 'read_file', arguments: '{}' },
      ] },
      { role: 'tool', content: 'done', toolCallId: 'call-a', toolOk: true,
        toolImages: [{ id: 'f4f82d73-4c42-4b3f-95b5-a8646ab58d9f', name: 'screen.png', mimeType: 'image/png', size: 8 }] },
    ] },
    spec: {
      dataDir: 'C:/data', agentId: 'agent-a', sessionId: 'session-a', model: agent.model,
      temperature: 0.4, toolNames: [], toolMode: 'selected', skillIds: [],
      workspace: agent.workspace, sandboxLevel: 'project', native: true,
    },
  });

  assert.deepEqual(context.chatMessages.map(message => message.role),
    ['system', 'user', 'assistant', 'tool']);
  assert.match(context.chatMessages[1]?.content ?? '', /附件不存在：lost\.png/);
  assert.equal(context.chatMessages[2]?.toolCalls?.[0]?.id, 'call-a');
  assert.equal(context.chatMessages[3]?.toolCallId, 'call-a');
  assert.equal(context.chatMessages[3]?.toolOk, true);
  assert.deepEqual(context.chatMessages[3]?.toolImages,
    [{ id: 'f4f82d73-4c42-4b3f-95b5-a8646ab58d9f', name: 'screen.png', mimeType: 'image/png', size: 8 }]);
  assert.ok(!('allowDelegate' in (promptOptions ?? {})));
  assert.equal(promptOptions?.mainAgent, true);
  assert.equal(promptOptions?.promptProfile, 'balanced');
  assert.equal(promptOptions?.providedToolsOnly, true);
  assert.equal((promptOptions?.toolDefs as { name: string }[])
    .some(tool => tool.name === 'create_collaboration'), true);
});

for (const native of [true, false]) {
  test(`季风角色共创档在${native ? '原生' : '文本'}模式隐藏并拒绝工程工具`, async t => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'monsoon-creative-tools-'));
    t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
    await fs.writeFile(path.join(dataDir, 'providers.json'), JSON.stringify({ providers: [{
      id: 'provider', baseUrl: 'http://127.0.0.1:9/v1', models: ['model-a'],
    }] }));
    const service = new MonsoonChatPreparation(dataDir, {
      prepare: async (_id, spec) => new SessionRunner({ ...spec, mainAgent: true }),
      releasePreparation: () => {},
    }, {
      ...createMonsoonChatPorts({
        loadToolDefs: loadAgentToolDefs, loadCollaborationTools: async () => [], teamTools: () => [],
        buildPrompt: buildConversationSystemPrompt, prependPrompt: prependSystemPrompt,
        resolveImages: async () => ({ images: [], missing: [] }),
      }),
      loadAgent: async () => ({ ...agent, promptProfile: 'creative', tools: ['read_file'] }),
      resolveNativeMode: async () => ({ native }),
    });
    const hidden = ['register_tool', 'review_changes'];
    const requests: { tools?: { function: { name: string } }[]; messages: ContextMessage[] }[] = [];
    t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
      requests.push(JSON.parse(String(init.body)));
      const attemptedTool = hidden[requests.length - 1];
      const delta = !attemptedTool ? { content: '继续共创。' } : native
        ? { tool_calls: [{ index: 0, id: `call-${requests.length}`, type: 'function',
          function: { name: attemptedTool, arguments: '{}' } }] }
        : { content: formatTextToolCall(attemptedTool, {}) };
      const finish_reason = native && attemptedTool ? 'tool_calls' : 'stop';
      return new Response(`data: ${JSON.stringify({ choices: [{ delta, finish_reason }] })}\n\ndata: [DONE]\n\n`,
        { headers: { 'Content-Type': 'text/event-stream' } });
    });
    const prepared = await service.prepare({ agentId: agent.id, sessionId: 'session-a', inputRunId: 'run-a',
      messages: [{ role: 'user', content: '一起写个故事' }] });
    const output = await prepared.runner.chat(prepared.systemPrompt, prepared.chatMessages, () => {}, 'run-a');

    assert.equal(output.content, '继续共创。');
    assert.equal(requests.length, 3);
    const initial = requests[0];
    const prompt = initial.messages.find(message => message.role === 'system')?.content ?? '';
    assert.match(prompt, /^# 独特构想与角色空间\n\n## 核心身份与角色主权（最高准则）\n\nrole/);
    assert.doesNotMatch(prompt, /register_tool|review_changes/);
    const offered = native ? initial.tools?.map(tool => tool.function.name).join(' ') ?? '' : prompt;
    for (const visible of ['read_file', 'ask', 'framework_guide', 'recall_search']) {
      assert.ok(offered.includes(visible), `${visible} should stay available`);
    }
    assert.doesNotMatch(offered, /register_tool|review_changes/);
    const nextContext = JSON.stringify(requests.at(-1)?.messages);
    const denial = native ? '工具未在本轮授权：' : 'not authorized for this turn: ';
    for (const name of hidden) assert.ok(nextContext.includes(`${denial}${name}`));
  });
}

test('a saved tool-heavy turn retains its compiled prefix when the user asks another question', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'monsoon-reference-prefix-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const repository = new FileMonsoonSessionRepository(dataDir);
  const service = new MonsoonChatPreparation(dataDir, {
    prepare: async (_id, spec) => new SessionRunner(spec), releasePreparation: () => {},
  }, {
    ...createMonsoonChatPorts({
      loadToolDefs: async () => [], loadCollaborationTools: async () => [], teamTools: () => [],
      buildPrompt: async () => 'Fixed system prompt', prependPrompt: prependSystemPrompt,
      resolveImages: async () => ({ images: [], missing: [] }),
    }),
    loadAgent: async () => agent, resolveNativeMode: async () => ({ native: true }),
  });
  const timestamp = '2026-01-01T00:00:00.000Z';
  const identity = { sessionId: 'session-a', agentId: agent.id };
  const firstUser = { role: 'user' as const, content: 'Review the records' };
  const first = await service.prepare({ ...identity, inputRunId: 'run-1', messages: [firstUser] });
  const liveTail: ContextMessage[] = [
    { role: 'user', origin: 'framework', placement: 'before-human', content: 'Reference from memory' },
    { role: 'user', origin: 'framework', content: 'Ordinary runtime notice' },
  ];
  for (let n = 0; n < 240; n++) {
    const id = `call-${n}`;
    liveTail.push(
      { role: 'assistant', content: '',
        toolCalls: [{ id, name: 'read_file', arguments: JSON.stringify({ path: `record-${n}` }) }] },
      { role: 'tool', toolCallId: id, content: `Result ${n}` },
    );
  }
  const options = { identity: { baseUrl: 'https://example.test/v1', model: agent.model },
    forwardToolNames: new Map<string, string>() };
  const prefix = compileModelMessages([...first.chatMessages, ...liveTail], options);
  assert.deepEqual(prefix.slice(1, 4).map(message => message.content),
    ['Reference from memory', firstUser.content, 'Ordinary runtime notice']);
  const answer = { role: 'assistant' as const, content: 'Review complete' };
  const saved = await repository.create({
    id: identity.sessionId, agentId: agent.id, agentName: agent.name, title: 'Review', model: agent.model,
    systemPrompt: first.systemPrompt, createdAt: timestamp, updatedAt: timestamp, messages: [
      { ...firstUser, id: 'user-1', timestamp },
      { ...answer, id: 'run-1', timestamp, runCommitted: true, contextExact: true, nativeContext: [...liveTail, answer] },
    ],
  });
  const nextUser = { role: 'user' as const, content: 'Which record is next?' };
  await repository.replace({ ...saved, messages: [...saved.messages,
    { ...nextUser, id: 'user-2', timestamp },
    { role: 'assistant', content: '', id: 'run-2', timestamp, runCommitted: false },
  ] }, saved.revision, 'content');
  const second = await service.prepare({ ...identity, inputRunId: 'run-2', messages: [nextUser] },
    () => repository.get(agent.id, identity.sessionId));
  const compiled = compileModelMessages(second.chatMessages, options);
  assert.deepEqual(compiled.slice(0, prefix.length), prefix);
  assert.deepEqual(compiled.slice(prefix.length), [answer, nextUser]);
});
