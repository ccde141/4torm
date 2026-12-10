import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadSessionToolSets } from '../../../engine/conversation/session-tool-assembly.js';
import { buildTextToolProtocol } from '../../../engine/shared/text-tool-prompt.js';
import { resolveToolTransportContract } from '../../../model-runtime/config/tool-transport-contract.js';
import type { TideTask } from '../domain/task.js';
import { prepareConversation } from './tide-conversation.js';
import { buildTideInputContext } from './input-context.js';
import { loadAgent } from '../../../engine/shared/agent-loader.js';
import { SessionRunner } from '../../../engine/conversation/session-runner.js';
import { browserRuntime } from '../../../services/browser-runtime.js';
import { agentRolePromptFile } from '../../../services/data-paths.js';
import { listMemory, readMemory, writeMemory } from '../../../engine/shared/agent-memory.js';

test('Tide text prompt lists the same authorized virtual tools as SessionRunner', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tide-tool-catalog-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  await fs.mkdir(path.join(dataDir, 'agents'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'agents', 'registry.json'), JSON.stringify({
    worker: { id: 'worker', name: 'Worker', model: 'test:model',
      config: { toolMode: 'selected', tools: [], skills: [], promptProfile: 'creative' } },
  }));
  const roleFile = agentRolePromptFile(dataDir, 'worker');
  await fs.mkdir(path.dirname(roleFile), { recursive: true });
  await fs.writeFile(roleFile, '按守夜人的口吻说明。');
  const provider = { id: 'test', baseUrl: 'http://localhost:11434/v1' };
  await fs.writeFile(path.join(dataDir, 'providers.json'), JSON.stringify({ providers: [{
    ...provider, toolTransports: { model: { status: 'text-required', checkedAt: '2026-01-01',
      fingerprint: resolveToolTransportContract(provider, 'model').fingerprint } },
  }] }));
  const task = { id: 'task-1', name: '巡检', schedule: 'every 5m', prompt: '检查',
    agentId: 'worker', repeatCount: -1, pushMode: 'accumulate', windowN: 1,
    selfLoop: true, originalPrompt: '巡查服务是否异常', consecutiveErrors: 0, enabled: true,
    createdAt: '2026-01-01T00:00:00.000Z' } satisfies TideTask;
  const prepared = await prepareConversation(dataDir, task);
  const runtime = (await loadSessionToolSets({
    dataDir, agentId: 'worker', model: 'test:model', temperature: 0.7,
    toolNames: [], toolMode: 'selected', skillIds: [],
    workspace: 'data/agents/worker/.workspace/', sandboxLevel: 'project',
    allowAsk: false,
  })).runtime;
  assert.equal(runtime.some(tool => tool.name === 'review_changes'), true);
  assert.equal(runtime.some(tool => tool.name === 'memory_manage'), true);
  assert.equal(prepared.systemPrompt.includes(buildTextToolProtocol(runtime)), true);
  assert.match(prepared.systemPrompt, /敏锐哨兵：用角色自己鲜活、有判断力的语感写简报/);
  assert.match(prepared.systemPrompt, /^按守夜人的口吻说明。/);
  assert.match(prepared.systemPrompt, /4torm 的「潮汐 · 无人值守定时任务」场景/);
  assert.match(prepared.systemPrompt, /最初设定的最高目标/);
  assert.match(prepared.systemPrompt, /连续无新变化.*轻量例行复查/);
  assert.match(prepared.systemPrompt, /\[NEXT: 下一轮要复查的具体对象\/线索与判定标准\]/);
  assert.match(prepared.turnInput.content, /最高目标[\s\S]*巡查服务是否异常[\s\S]*本轮具体任务\n检查/);
});

test('scheduled Tide context supplies its own browser owner without enabling interactive human tools', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tide-browser-owner-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  await fs.mkdir(path.join(dataDir, 'agents'), { recursive: true });
  await fs.mkdir(path.join(dataDir, 'skills'), { recursive: true });
  await fs.cp(new URL('../../../../../data/skills/browser/', import.meta.url), path.join(dataDir, 'skills/browser'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'agents/registry.json'), JSON.stringify({ a: { id: 'a', name: 'A',
    model: 'test:model', config: { skills: ['browser'], tools: [], toolMode: 'selected' } } }));
  await fs.writeFile(path.join(dataDir, 'providers.json'), JSON.stringify({ providers: [{
    id: 'test', baseUrl: 'https://unused.invalid/v1', nativeMode: 'native', models: ['model'] }] }));
  const context = await buildTideInputContext(dataDir, (await loadAgent(dataDir, 'a'))!, 'task-session', { userMessage: 'inspect' });
  let calls = 0, owner: string | undefined;
  t.mock.method(browserRuntime, 'execute', async input => { owner = input.ownerId; return 'inspected'; });
  const runner = new SessionRunner({ ...context.opts, native: true, llmTransform: () => ({ call: async () => ++calls === 1
    ? { content: '', finishReason: 'tool_calls', toolCalls: [{ id: 'browser', name: 'browser', arguments: '{"action":"inspect"}' }] }
    : { content: 'done', finishReason: 'stop' } }) });
  await runner.chat(context.systemPrompt, [{ role: 'user', content: 'inspect' }], () => {});
  assert.equal(owner, 'tide:a:task-session'); assert.equal(context.opts.sessionId, undefined);
  assert.equal(context.opts.allowAsk, false); assert.ok(!('allowDelegate' in context.opts));
});

test('潮汐只按需使用记忆，写入保持绑定 Agent 和潮汐会话来源', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tide-memory-owner-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  await fs.mkdir(path.join(dataDir, 'agents'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'agents/registry.json'), JSON.stringify({ a: { id: 'a', name: 'A',
    model: 'test:model', config: { tools: [], toolMode: 'selected' } } }));
  await fs.writeFile(path.join(dataDir, 'providers.json'), JSON.stringify({ providers: [{
    id: 'test', baseUrl: 'https://unused.invalid/v1', nativeMode: 'native', models: ['model'] }] }));
  const now = new Date().toISOString();
  const own = await writeMemory(dataDir, 'a', { summary: 'Fixture memory A', detail: 'MANUAL_REFERENCE_A',
    category: 'feedback', source: 'test', now, tier: 'frequent' });
  await writeMemory(dataDir, 'b', { summary: 'Fixture memory B', detail: 'MANUAL_REFERENCE_B',
    category: 'feedback', source: 'test', now, tier: 'frequent' });
  const context = await buildTideInputContext(dataDir, (await loadAgent(dataDir, 'a'))!, 'task-session', { userMessage: 'inspect' });
  const calls = [
    { id: 'read', name: 'recall_read', arguments: JSON.stringify({ id: `memory:${own.slug}` }) },
    { id: 'write', name: 'memory_manage', arguments: JSON.stringify({ action: 'create',
      summary: 'Tide entry', detail: 'Fixture output' }) },
  ];
  const runner = new SessionRunner({ ...context.opts, llmTransform: () => ({ call: async () => {
    const call = calls.shift();
    return call ? { content: '', finishReason: 'tool_calls', toolCalls: [call] }
      : { content: 'done', finishReason: 'stop' };
  } }) });
  const results: string[] = [];
  await runner.chat(context.systemPrompt, [{ role: 'user', content: 'inspect', origin: 'framework' }], event => {
    if (event.type === 'tool-result' && event.ok) results.push(event.result);
  });
  const entry = (await listMemory(dataDir, 'a')).find(item => item.summary === 'Tide entry');
  const stored = entry && await readMemory(dataDir, 'a', entry.slug);
  assert.doesNotMatch(context.systemPrompt, /MANUAL_REFERENCE_A|MANUAL_REFERENCE_B/);
  assert.ok(results.some(result => result.includes('MANUAL_REFERENCE_A')));
  assert.equal(stored?.source, 'tide');
  assert.equal(stored?.originSession, 'task-session');
  assert.deepEqual((await listMemory(dataDir, 'b')).map(item => item.summary), ['Fixture memory B']);
});
