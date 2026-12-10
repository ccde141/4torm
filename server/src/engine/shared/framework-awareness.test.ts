import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildCompactFrameworkAwareness, buildFrameworkAwarenessSection } from './framework-awareness.js';
import { buildSubAgentMeta } from './meta-prompt.js';
import type { LoadedAgent } from './agent-loader.js';
import { buildConversationSystemPrompt, type PromptBuildOpts } from '../conversation/prompt-builder.js';
import { MAIN_ADVANCED_CAPABILITIES } from '../conversation/main-guidance.js';

const agent: LoadedAgent = {
  id: 'agent-a', name: '分析员', model: 'provider:model', rolePrompt: 'ROLE-MARKER',
  promptProfile: 'balanced',
  temperature: 0.7, tools: [], toolMode: 'selected', skills: [], workspace: 'workspace',
  sandboxLevel: 'project',
};
const tools = [{ name: 'read_file', description: '读取文件', parameters: { type: 'object' } }];

function assertAwareness(prompt: string): void {
  assert.equal(prompt.split('## 4torm 功能区认知').length - 1, 1);
  assert.ok(prompt.includes(buildFrameworkAwarenessSection()));
  assert.match(prompt, /以上概念说明不授予额外能力/);
}

function assertNoExecutionGuide(prompt: string): void {
  assert.doesNotMatch(prompt, /## 4torm 框架导航|## 能力扩展|## 可用工具|JSON 调用信封|"type":"tool_call"|docs\//);
}

async function isolated(run: (root: string) => Promise<void> | void): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'framework-awareness-'));
  try { await run(root); }
  finally { await rm(root, { recursive: true, force: true }); }
}

function conversationOptions(root: string, native: boolean): PromptBuildOpts {
  return {
    rolePrompt: agent.rolePrompt, toolDefs: tools, workspace: 'workspace', workspaceAbs: root,
    projectDir: root, sandboxLevel: 'project', skillIds: [], dataDir: root,
    agentId: agent.id, native, allowAsk: false,
  };
}

test('功能区认知描述工作形式与身份，不注入工具或文件访问协议', () => {
  const prompt = buildFrameworkAwarenessSection();
  assertAwareness(prompt);
  assertNoExecutionGuide(prompt);
  for (const area of ['季风', '对流', '信风', '气旋', '潮汐']) assert.ok(prompt.includes(area));
  assert.match(prompt, /严格依赖模式.*条件交接模式/s);
  assert.match(prompt, /同一个池中 Agent.*各位置有独立的会话和忙闲状态/s);
  assert.match(prompt, /更换绑定 Agent 不会清空工位已有资料/);
  assert.match(prompt, /任务板、记忆.*不能替代真实运行状态/s);
});

test('季风主会话两种工具协议恰好注入一次认知，保留角色与实际能力限制', async () => {
  await isolated(async root => {
    for (const native of [false, true]) {
      const prompt = await buildConversationSystemPrompt({
        ...conversationOptions(root, native), mainAgent: true, sessionId: 'session-a',
      });
      assert.equal(prompt.split('## 高级功能区与使用时机').length - 1, 1);
      assert.ok(prompt.includes(MAIN_ADVANCED_CAPABILITIES));
      assert.ok(!prompt.includes(buildFrameworkAwarenessSection()));
      assert.match(prompt, /你.*季风/);
      assert.match(prompt, /本轮未开放时，明确告诉人类要开启哪项开关/);
      assert.match(prompt, /## 角色设定\n\nROLE-MARKER/);
      assert.ok(prompt.indexOf('## 唯一写保护') < prompt.indexOf('## 角色设定'));
      assert.ok(prompt.indexOf('## 角色设定') < prompt.indexOf('## 4torm 协作常识'));
      assert.doesNotMatch(prompt, /### 信风工作流|### 气旋工作室|### 潮汐自动任务/);
      if (native) assert.doesNotMatch(prompt, /"type":"tool_call"/);
    }
  });
});

test('受限的 Agent 团队成员保留本轮委托与受限能力身份', async () => {
  await isolated(async root => {
    for (const native of [false, true]) {
      const member = await buildConversationSystemPrompt({
        ...conversationOptions(root, native), providedToolsOnly: true, surfaceGuidanceOnly: true,
        surfaceMeta: buildSubAgentMeta('你是季风当前会话的 Agent 团队成员，只执行主 Agent 本轮委托。', '季风 · Agent 团队'),
      });
      assert.ok(member.includes(buildCompactFrameworkAwareness('季风 · Agent 团队')));
      assert.doesNotMatch(member, /4torm 功能区认知/);
      assert.match(member, /只执行主 Agent 本轮委托/);
      assert.doesNotMatch(member, /## 4torm 框架导航|## 能力扩展|### ask\n|### delegate\n/);
    }
  });
});

test('SubAgent 的功能区认知保留委托边界', () => {
  const subAgent = buildSubAgentMeta('只核验接口定义。');
  assert.equal(subAgent.split('## 4torm 身份边界与工区坐标').length - 1, 1);
  assert.ok(subAgent.includes(buildCompactFrameworkAwareness('隔离执行子任务')));
  assert.doesNotMatch(subAgent, /4torm 功能区认知/);
  assert.match(subAgent, /不能调用 delegate 继续递归委托/);
  assert.match(subAgent, /只核验接口定义/);
});
