import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { LoadedAgent } from '../../../engine/shared/agent-loader.js';
import { listMemory, readMemory } from '../../../engine/shared/agent-memory.js';
import type { ConvectionSessionData } from '../infrastructure/session-store.js';
import {
  executeConvectionMemoryTool,
  withConvectionMemoryTools,
} from './convection-memory.js';
import { buildAgentMessages } from './participant-context.js';

test('对流参会者有私有记忆工具，会议议题不会触发自动注入', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'convection-memory-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));

  await executeConvectionMemoryTool(dataDir, 'agent-a', 'memory_manage', {
    action: 'create',
    summary: 'release-alpha preference', detail: 'A 记得用户偏好灰度发布。', category: 'fact', tags: 'release-alpha',
  }, 'room-fixture');
  const session: ConvectionSessionData = { id: 'room-fixture', title: 'Release', chairAgentId: 'chair',
    participantAgentIds: ['agent-a', 'agent-b'], topic: 'release-alpha preference', publicMessages: [],
    chairMessages: [], createdAt: '', updatedAt: '' };
  const agent: LoadedAgent = { id: 'agent-a', name: 'Agent A', model: 'fixture:model', rolePrompt: '',
    promptProfile: 'balanced', temperature: 0.7, tools: [], toolMode: 'selected', skills: [],
    workspace: '', sandboxLevel: 'project' };

  for (const native of [true, false]) {
    const { messages, toolDefs } = await buildAgentMessages(dataDir, session, agent, native);
    assert.doesNotMatch(messages[0].content, /灰度发布/);
    assert.deepEqual(toolDefs.map(tool => tool.name), ['recall_search', 'recall_read', 'memory_manage']);
  }

  const [row] = await listMemory(dataDir, 'agent-a');
  const args = { id: `memory:${row.slug}` };
  assert.match(await executeConvectionMemoryTool(dataDir, 'agent-a', 'recall_search',
    { kind: 'memory', query: 'release-alpha' }) ?? '', /release-alpha/);
  assert.match(await executeConvectionMemoryTool(dataDir, 'agent-a', 'recall_read', args) ?? '', /灰度发布/);
  await assert.rejects(executeConvectionMemoryTool(dataDir, 'agent-b', 'recall_read', args), /RECALL_SOURCE_UNAVAILABLE/);
  const entry = await readMemory(dataDir, 'agent-a', row.slug);
  assert.equal(entry?.source, 'convection');
  assert.equal(entry?.originSession, session.id);
});

test('对流追加记忆工具但不复制已有同名定义', () => {
  const existing = { name: 'recall_search', description: 'existing' };
  const tools = withConvectionMemoryTools([existing]);
  assert.deepEqual(tools.map(tool => tool.name), ['recall_search', 'recall_read', 'memory_manage']);
  assert.equal(tools[0], existing);
});

test('非记忆工具不会被对流记忆执行器截获', async () => {
  assert.equal(await executeConvectionMemoryTool('unused', 'agent-a', 'read_file', {}), null);
});
