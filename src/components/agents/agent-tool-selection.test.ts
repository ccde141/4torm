import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getDefaultSkillSelection,
  getEffectiveLocalTools,
  getInitialToolSelection,
  toolGrantsForSave,
} from './agent-tool-selection.js';

const tools = [
  { name: 'read_file', executorType: 'builtin' },
  { name: 'custom_tool', executorType: 'custom' },
];

test('新建 Agent 时显式选中全部框架内置工具', () => {
  assert.deepEqual(
    [...getInitialToolSelection(tools, [], undefined, true)],
    ['read_file'],
  );
});

test('旧 Agent 的空配置继续展开为全部框架内置工具', () => {
  assert.deepEqual(
    [...getInitialToolSelection(tools, [], undefined, false)],
    ['read_file'],
  );
});

test('delegation-managed tools are opt-out from defaults while historical selections remain intact', () => {
  const catalog = [...tools, {
    name: 'wait_delegation', executorType: 'builtin', source: 'framework', managedBy: 'delegation',
  } as const];
  assert.deepEqual([...getInitialToolSelection(catalog, [], undefined, true)], ['read_file']);
  assert.deepEqual([...getInitialToolSelection(catalog, [], undefined, false)], ['read_file']);
  assert.deepEqual([...getInitialToolSelection(catalog, ['wait_delegation'], 'all', false)], ['read_file', 'wait_delegation']);
  assert.deepEqual([...getInitialToolSelection(catalog, ['wait_delegation'], 'selected', false)], ['wait_delegation']);
});

test('显式清空工具后不再预览本地工具', () => {
  assert.deepEqual(
    getEffectiveLocalTools(tools, new Set()).map(tool => tool.name),
    [],
  );
});

test('显式配置后只预览选中的本地工具', () => {
  assert.deepEqual(
    getEffectiveLocalTools(tools, new Set(['custom_tool'])).map(tool => tool.name),
    ['custom_tool'],
  );
});

test('仅选择 MCP 工具时不预览本地工具', () => {
  assert.deepEqual(getEffectiveLocalTools(tools, new Set(['mcp:demo:search'])), []);
});

test('只保存其他 Agent 配置时保留原工具模式，清空勾选时才显式保存空授权', () => {
  const saved = { toolMode: 'all', tools: ['mcp:docs:*'] } as const;
  const grants = { toolMode: saved.toolMode, tools: [...saved.tools] };
  assert.deepEqual(toolGrantsForSave(grants, null), grants);
  assert.deepEqual(toolGrantsForSave({ tools: [] }, null), { tools: [] });
  assert.deepEqual(toolGrantsForSave(grants, new Set()), { toolMode: 'selected', tools: [] });
  assert.deepEqual(toolGrantsForSave({}, null, new Set(['read_file'])), { toolMode: 'selected', tools: ['read_file'] });
  assert.deepEqual([...getInitialToolSelection(tools, grants.tools, grants.toolMode, false)], ['read_file', 'mcp:docs:*']);
});

test('新建 Agent 默认只启用浏览器技能，其余由人勾选', () => {
  assert.deepEqual(
    [...getDefaultSkillSelection([{ id: 'code' }, { id: 'browser' }, { id: 'docs' }], [], true)],
    ['browser'],
  );
});

test('编辑 Agent 时保留已明确保存的技能选择', () => {
  assert.deepEqual(
    [...getDefaultSkillSelection([{ id: 'code' }, { id: 'browser' }, { id: 'docs' }], ['browser'], false)],
    ['browser'],
  );
});
