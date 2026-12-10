import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildConversationSystemPrompt } from '../../../engine/conversation/prompt-builder.js';
import { buildTideMeta } from './meta.js';

test('潮汐两种工具协议只保留无人值守规则、沙箱与本轮工具', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tide-awareness-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.match(buildTideMeta('rigorous'), /严格巡检：重基线比对、证据定位与误报排除/);
  for (const native of [false, true]) {
    const prompt = await buildConversationSystemPrompt({
      rolePrompt: 'ROLE-MARKER', toolDefs: [{ name: 'fixture_read', description: 'FIXTURE-TOOL' }],
      workspace: 'workspace', workspaceAbs: root,
      projectDir: root, sandboxLevel: 'project', skillIds: [], dataDir: root,
      agentId: 'agent-a', native, allowAsk: false, surfaceMeta: buildTideMeta('balanced'), surfaceGuidanceOnly: true,
    });
    assert.match(prompt, /本轮没有人类实时回答问题，也没有子 Agent 委托/);
    assert.match(prompt, /先对照上次运行记录或既有基线，再做本轮真实检查/);
    assert.match(prompt, /幂等低扰动，异常只取证不硬修/);
    assert.match(prompt, /无实质变化 → 用一两句清爽简报/);
    assert.match(prompt, /清爽值班：简洁自然地陈述关键变化/);
    assert.match(prompt, /4torm 的「潮汐 · 无人值守定时任务」场景/);
    assert.equal(prompt.split('## 4torm 身份边界与工区坐标').length - 1, 1);
    assert.ok(prompt.indexOf('## 4torm 身份边界与工区坐标') < prompt.indexOf('ROLE-MARKER'));
    assert.match(prompt, /## 唯一写保护/);
    assert.match(prompt, /ROLE-MARKER/);
    assert.doesNotMatch(prompt, /## 4torm 功能区认知|## 4torm 框架导航|## 能力扩展|主动引导|### ask\n|### delegate\n/);
    assert.equal(prompt.includes('FIXTURE-TOOL'), !native);
  }
});
