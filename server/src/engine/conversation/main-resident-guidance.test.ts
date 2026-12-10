import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildConversationSystemPrompt, type PromptBuildOpts } from './prompt-builder.js';
import { replaceMainTextToolDirectory } from './main-prompt.js';
import { executeFrameworkGuideTool } from './framework-guide-tool.js';
import {
  MAIN_ADVANCED_CAPABILITIES, MAIN_CAPABILITY_GUIDANCE, MAIN_COLLABORATION_SEMANTICS, MAIN_COMPLETION,
  MAIN_PROFILE_STANCE, MAIN_TEAM, MAIN_TEAM_RESIDENT, MAIN_DELEGATION_RESIDENT,
} from './main-guidance.js';
import { teamToolDefs } from './team/tools.js';
import { buildVirtualToolDefs } from './virtual-tools.js';

async function isolated(run: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'monsoon-resident-'));
  try { await run(root); }
  finally { await rm(root, { recursive: true, force: true }); }
}

function options(root: string, native: boolean): PromptBuildOpts {
  return {
    mainAgent: true, rolePrompt: 'ROLE-END', toolDefs: teamToolDefs(),
    workspace: '.', workspaceAbs: root, projectDir: root, sandboxLevel: 'project',
    skillIds: [], dataDir: root, agentId: 'agent-fixture', sessionId: 'session-fixture',
    native,
  };
}

function assertOnce(prompt: string, text: string): void {
  assert.equal(prompt.split(text).length - 1, 1);
}

test('单线协作提示词保留路由和基础规则，详细派工按需读取', async () => {
  await isolated(async root => {
    for (const native of [true, false]) {
      const opts = options(root, native);
      const definitions = structuredClone(opts.toolDefs);
      const prompt = await buildConversationSystemPrompt(opts);
      assert.ok(!prompt.includes(MAIN_TEAM));
      assert.ok(!prompt.includes(MAIN_TEAM_RESIDENT));
      assert.match(prompt, /framework_guide.*`team`/);
      for (const id of ['ask', 'background', 'board', 'memory'] as const) {
        assertOnce(prompt, MAIN_CAPABILITY_GUIDANCE[id]);
      }
      assertOnce(prompt, '## 协作偏好');
      assert.deepEqual(opts.toolDefs, definitions);
      if (native) {
        assert.doesNotMatch(prompt, /参数 JSON Schema：|JSON 调用信封|"type":"tool_call"/);
        assert.doesNotMatch(prompt, /^### team_/m);
      } else {
        assert.match(prompt, /JSON 调用信封/);
        for (const definition of definitions) {
          assertOnce(prompt, `### ${definition.name}\n`);
        }
      }
    }
  });
});

test('四区一级认知始终常驻，未开放的三级操作仍被拒绝', async () => {
  await isolated(async root => {
    const opts = options(root, true);
    const prompt = await buildConversationSystemPrompt(opts);
    assertOnce(prompt, MAIN_ADVANCED_CAPABILITIES);
    for (const area of ['convection', 'tradewind', 'cyclone', 'tide']) {
      assert.ok(prompt.includes(`（${area}）`));
      const result = executeFrameworkGuideTool({
        mainAgent: true, dataDir: root, agentId: opts.agentId, sessionId: opts.sessionId,
        args: { capability: area, view: 'tools' }, toolDefs: [
          ...buildVirtualToolDefs(true, { allowFrameworkStatus: true }),
          ...opts.toolDefs,
        ],
      });
      assert.equal(result.ok, false, area);
      assert.match(result.result, /该能力当前未开放/);
    }
    assert.equal(MAIN_ADVANCED_CAPABILITIES.split('例如').length - 1, 4);
    assert.match(MAIN_ADVANCED_CAPABILITIES, /协作图.*分组.*联络、派发关系/);
    assert.doesNotMatch(prompt, /#### action:|framework_capability_cyclone|start_collaboration_seat_chat|update_collaboration_structure/);
  });
});

test('独特构想在四区工具全关时仍知晓五工区与权限边界', async () => {
  await isolated(async root => {
    for (const native of [true, false]) {
      const prompt = await buildConversationSystemPrompt({
        ...options(root, native), promptProfile: 'creative', providedToolsOnly: true,
        toolDefs: buildVirtualToolDefs(true, { allowFrameworkStatus: true, promptProfile: 'creative' }),
      });
      assert.ok(prompt.startsWith(MAIN_PROFILE_STANCE.creative('ROLE-END')));
      const heading = '## 4torm 身份边界与工区坐标';
      assertOnce(prompt, heading);
      assert.ok(prompt.indexOf('## 唯一写保护') < prompt.indexOf(heading));
      const awareness = prompt.slice(prompt.indexOf(heading));
      assert.match(awareness, /「季风 · 主对话与总控台」/);
      assert.match(awareness, /五个工区各自独立.*\*\*季风\*\*.*\*\*对流\*\*.*\*\*气旋\*\*.*\*\*信风\*\*.*\*\*潮汐\*\*/);
      assert.match(awareness, /以上说明不授予任何跨区权限/);
      assert.doesNotMatch(prompt, /## 高级功能区与使用时机|## 4torm 框架导航|\b(?:convection|cyclone|tradewind|tide)` ·/);
    }
  });
});

test('各档工作风格与协作偏好都能直接回复人类并请求缺少的工区权限', async () => {
  await isolated(async root => {
    for (const native of [true, false]) {
      for (const promptProfile of ['rigorous', 'balanced', 'creative'] as const) {
        for (const collaborationMode of ['single', 'subagents', 'cross-area'] as const) {
          const prompt = await buildConversationSystemPrompt({
            ...options(root, native), promptProfile, collaborationMode, providedToolsOnly: true,
            toolDefs: buildVirtualToolDefs(true, { allowAsk: false, allowFrameworkStatus: true, promptProfile }),
          });
          assert.match(prompt, /先在回复里给出当前能提供的答复或建议，再说明哪一步受阻/);
          assertOnce(prompt, '明确告诉人类要开启哪项开关');
          assert.match(prompt, /工区已开启但操作仍缺授权时，只请求完成该操作所需的权限/);
          assert.doesNotMatch(prompt, /^### ask$/m);
        }
      }
    }
  });
});

test('缺少 Agent 团队执行工具时不注入完整派工规则', async () => {
  await isolated(async root => {
    for (const native of [true, false]) {
      for (const toolDefs of [[], teamToolDefs().filter(tool => tool.name === 'team_read')]) {
        const prompt = await buildConversationSystemPrompt({ ...options(root, native), toolDefs });
        assert.ok(!prompt.includes(MAIN_TEAM));
        assert.doesNotMatch(prompt, /^### Agent 团队操作$|team_start|team_create|team_dispatch/m);
        if (toolDefs.length) assert.match(prompt, /team_read/);
        assertOnce(prompt, MAIN_ADVANCED_CAPABILITIES);
      }
    }
  });
});

test('关闭询问入口后不常驻询问规则，其他本会话规则继续提供', async () => {
  await isolated(async root => {
    const prompt = await buildConversationSystemPrompt({ ...options(root, true), allowAsk: false, collaborationMode: 'subagents' });
    assert.ok(!prompt.includes(MAIN_CAPABILITY_GUIDANCE.ask));
    assertOnce(prompt, MAIN_TEAM_RESIDENT);
    assert.ok(!prompt.includes(MAIN_TEAM));
    for (const id of ['background', 'board', 'memory'] as const) {
      assertOnce(prompt, MAIN_CAPABILITY_GUIDANCE[id]);
    }
  });
});

test('原生与文本模式均按档位排位，独特构想沿用真实工具和写保护', async () => {
  await isolated(async root => {
    for (const native of [true, false]) {
      const base: PromptBuildOpts = { ...options(root, native), providedToolsOnly: true, skillIds: ['writing'], toolDefs: [
        ...buildVirtualToolDefs(true, { allowFrameworkStatus: true, promptProfile: 'creative' }),
        { name: 'register_tool', description: '注册', parameters: {} },
        { name: 'review_changes', description: '核查', parameters: {} },
        ...['read_file', 'web_search', 'recall_search', 'use_skill'].map(name => ({ name, description: 'test', parameters: {} })),
        { name: 'framework_capability_tradewind', description: '读工作流', parameters: {},
          frameworkCapability: { id: 'tradewind', title: '信风工作流', route: '只读查询', guidance: '' } },
      ] };
      const rigorous = await buildConversationSystemPrompt({ ...base, promptProfile: 'rigorous' });
      const balanced = await buildConversationSystemPrompt(base);
      const creative = await buildConversationSystemPrompt({ ...base, promptProfile: 'creative' });
      assert.equal(balanced, await buildConversationSystemPrompt({ ...base, promptProfile: 'balanced' }));
      assert.ok(rigorous.startsWith(MAIN_PROFILE_STANCE.rigorous));
      assert.match(rigorous, /^# 主 Agent · 严谨执行基调\n\n## 核心立场与实证先验/);
      assert.ok(rigorous.endsWith('ROLE-END'));
      assert.match(rigorous, /## 4torm 框架导航/);
      assert.match(rigorous, /## 能力扩展/);
      assert.match(rigorous, /review_changes/);
      assert.ok(balanced.startsWith(MAIN_PROFILE_STANCE.balanced));
      assert.match(balanced, /^# 主 Agent · 均衡回应基调/);
      assert.match(balanced, /## 唯一写保护[\s\S]+## 角色设定\n\nROLE-END\n\n## 4torm 协作常识/);
      assert.match(balanced, /需要查文档或扩展工具时按 `docs\/`/);
      assert.doesNotMatch(balanced, /## 4torm 框架导航|## 能力扩展|### 创建新工具/);
      for (const engineering of [rigorous, balanced]) assertOnce(engineering, MAIN_COMPLETION);
      assert.match(creative, /^# 独特构想与角色空间\n\n## 核心身份与角色主权（最高准则）\n\nROLE-END/);
      assert.match(creative, /真实工具边界[\s\S]+## 独特构想与提出内容准则[\s\S]+## 唯一写保护/);
      assert.match(creative, /鲜活、带着观点密度、画面感或替代路径的成型内容/);
      assert.match(creative, /碰到不可逆影响或缺少授权，先向人类确认/);
      assert.match(creative, /`tradewind` · \*\*信风工作流\*\*：只读查询/);
      assert.doesNotMatch(creative, /框架导航|能力扩展|review_changes|register_tool|\b(?:convection|cyclone|tide)` ·/);
      assert.doesNotMatch(creative, /高级功能区与使用时机|操作核验与人类交互/);
      if (!native) {
        for (const name of ['read_file', 'web_search', 'recall_search', 'use_skill', 'framework_capability_tradewind']) {
          assertOnce(creative, `### ${name}\n`);
        }
      }
      assert.ok(rigorous.length > balanced.length && balanced.length > creative.length);
    }
    assert.match(await buildConversationSystemPrompt({ ...options(root, true), promptProfile: 'creative', rolePrompt: '  ' }),
      /^# 独特构想与角色空间\n\n## 核心身份与角色主权（最高准则）\n\n你是一位有独到审美品位、敏锐洞察与鲜明个性的思想与创作伙伴/);
  });
});

test('常驻字数分级，协作模式只展开本档需要的手册', async () => {
  assert.ok(MAIN_COLLABORATION_SEMANTICS.rigorous.length >= 500 && MAIN_COLLABORATION_SEMANTICS.rigorous.length <= 840);
  assert.ok(MAIN_COLLABORATION_SEMANTICS.balanced.length >= 200 && MAIN_COLLABORATION_SEMANTICS.balanced.length <= 465);
  assert.ok(MAIN_COLLABORATION_SEMANTICS.creative.length <= 145);
  await isolated(async root => {
    const base = options(root, true);
    base.toolDefs.push({ name: 'start_delegation', description: '开始委托', parameters: {} });
    for (const promptProfile of ['rigorous', 'balanced', 'creative'] as const) {
      for (const collaborationMode of ['single', 'subagents', 'cross-area'] as const) {
        const prompt = await buildConversationSystemPrompt({ ...base, promptProfile, collaborationMode });
        assert.match(prompt, /framework_guide.*`team`.*`delegation`|framework_guide.*`delegation`.*`team`/);
        assert.ok(!prompt.includes(MAIN_TEAM));
        assert.ok(!prompt.includes(MAIN_CAPABILITY_GUIDANCE.delegation));
        assert.equal(prompt.includes(MAIN_TEAM_RESIDENT), promptProfile !== 'creative' && collaborationMode === 'subagents');
        assert.equal(prompt.includes(MAIN_DELEGATION_RESIDENT), promptProfile !== 'creative' && collaborationMode === 'cross-area');
      }
    }
  });
});

test('角色引用目录标记时，动态刷新只替换实际文本工具目录', async () => {
  await isolated(async root => {
    const rolePrompt = '请解释这些标记：\n<!-- 4torm:text-tools -->\n原有示例\n<!-- /4torm:text-tools -->';
    const tool = { name: 'active_tool', description: '本轮工具', parameters: {} };
    for (const promptProfile of ['rigorous', 'balanced', 'creative'] as const) {
      const opts = { ...options(root, false), promptProfile, rolePrompt, providedToolsOnly: true };
      const prompt = await buildConversationSystemPrompt({ ...opts, toolDefs: [{ ...tool, name: 'old_tool' }] });
      const refreshed = replaceMainTextToolDirectory(prompt, [tool]);
      assertOnce(refreshed, rolePrompt);
      assertOnce(refreshed, '## 文本工具调用协议');
      assert.match(refreshed, /### active_tool\n/);
      assert.doesNotMatch(refreshed, /### old_tool\n/);
    }
  });
});
