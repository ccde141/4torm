import assert from 'node:assert/strict';
import test from 'node:test';
import { assembleSessionToolSets } from './session-tool-assembly.js';

test('运行时只暴露超级工具而能力指南保留获准 action Schema', () => {
  const base = {
    loaded: [], interactive: true, mainAgent: true,
    allowAsk: false,
  };
  const compact = [{
    name: 'framework_capability_tradewind', description: '信风统一入口', parameters: {},
  }];
  const actions = [{
    name: 'start_workflow', description: '启动工作流', parameters: { type: 'object' },
  }];
  const sets = assembleSessionToolSets({
    ...base, extensionTools: compact, guideExtensionTools: actions,
  });

  assert.equal(sets.runtime.some(tool => tool.name === 'framework_capability_tradewind'), true);
  assert.equal(sets.runtime.some(tool => tool.name === 'start_workflow'), false);
  assert.equal(sets.guide.some(tool => tool.name === 'framework_capability_tradewind'), false);
  assert.equal(sets.guide.some(tool => tool.name === 'start_workflow'), true);
});

test('没有会话定位的入口不提供会话任务板', () => {
  const unattended = assembleSessionToolSets({
    loaded: [], interactive: false, mainAgent: false,
    allowAsk: false,
  });
  assert.equal(unattended.runtime.some(tool => tool.name === 'task_board'), false);
  const interactive = assembleSessionToolSets({
    loaded: [], interactive: true, mainAgent: false,
  });
  assert.equal(interactive.runtime.some(tool => tool.name === 'task_board'), true);
});

test('角色共创在主会话运行与指南目录中统一过滤旧定义，独立子入口保持既有工具', () => {
  const review = { name: 'review_changes', description: '旧定义', parameters: {} };
  const register = { name: 'register_tool', description: '扩展定义', parameters: {} };
  const input = { loaded: [review], interactive: true, promptProfile: 'creative' as const,
    extensionTools: [register], guideExtensionTools: [register] };
  const main = assembleSessionToolSets({ ...input, mainAgent: true });
  const branch = assembleSessionToolSets({ ...input, mainAgent: false });
  for (const tools of [main.runtime, main.guide]) {
    assert.ok(tools.every(tool => tool.name !== review.name && tool.name !== register.name));
  }
  assert.ok(branch.runtime.some(tool => tool.name === review.name));
  assert.ok(branch.runtime.some(tool => tool.name === register.name));
});

test('memory has exactly three public entries even when recall extensions are attached', () => {
  const tools = assembleSessionToolSets({ loaded: [], interactive: true, mainAgent: true,
    extensionTools: [{ name: 'recall_read', description: 'extension', parameters: {} }],
  }).runtime;
  assert.deepEqual(tools.filter(tool => /^(memory_|recall_)/.test(tool.name)).map(tool => tool.name).sort(),
    ['memory_manage', 'recall_read', 'recall_search']);
  assert.equal(new Set(tools.map(tool => tool.name)).size, tools.length);
});
