import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { LocaleProvider } from '../../i18n/LocaleContext.js';
import type { ToolDef } from '../../store/tools.js';
import {
  groupAgentTools,
  getCapabilitySelectionState,
  toggleCapabilitySelection,
  normalizeCapabilitySelection,
} from './agent-capability-groups.js';
import { useToolSelection } from './useAgentCapabilitySelection.js';

const capability = {
  id: 'tradewind', title: '信风工作流', route: '有明确节点和交接时使用',
};

const tools: ToolDef[] = [
  { name: 'read_file', description: 'read', category: 'io', dangerous: false,
    executorType: 'builtin', parameters: {}, source: 'framework', readonly: true },
  { name: 'tradewind_start', description: 'start', category: 'system', dangerous: false,
    executorType: 'builtin', parameters: {}, source: 'framework', readonly: true,
    frameworkCapability: capability },
  { name: 'tradewind_status', description: 'status', category: 'system', dangerous: false,
    executorType: 'builtin', parameters: {}, source: 'framework', readonly: true,
    frameworkCapability: capability },
  { name: 'custom_spoof', description: 'custom', category: 'custom', dangerous: false,
    executorType: 'custom', parameters: {}, source: 'custom', readonly: false,
    frameworkCapability: capability },
];

const css = registerHooks({ load(url, context, nextLoad) {
  return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : nextLoad(url, context);
} });
const { default: AgentToolCapabilities } = await import('./AgentToolCapabilities.js');
css.deregister();

test('四工区各显示一个可识别的开关，不显示工具数量或逐项授权', () => {
  const features = ['tradewind', 'cyclone', 'convection', 'tide'];
  const allTools = features.flatMap(id => tools.slice(1, 3).map(tool => ({
    ...tool, name: `${id}_${tool.name}`,
    frameworkCapability: { id, title: id, route: 'Feature overview' },
  })));
  const markup = renderToStaticMarkup(createElement(LocaleProvider, null, createElement(AgentToolCapabilities, {
    allTools, checkedTools: new Set(['framework_capability_tradewind']), mcpGroups: {}, onChange() {},
  })));
  assert.equal([...markup.matchAll(/class="agent-capability-card__toggle"/g)].length, features.length);
  assert.match(markup, /aria-label="tradewind" aria-pressed="true"/);
  assert.match(markup, /aria-label="cyclone" aria-pressed="false"/);
  assert.doesNotMatch(markup, /<details|<input|tradewind_tradewind_start|0\/2|1\/2|2\/2/);
});

test('编辑已有 Agent 保存时迁移旧勾选，并可用功能区开关撤销', async t => {
  const dom = new JSDOM('<main></main>');
  const { document } = dom.window;
  const globals = { window: dom.window, document, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = Object.getOwnPropertyDescriptors(globalThis);
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true });
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.equal(url, '/api/tools/catalog');
    return Response.json({ tools });
  });
  let selection!: ReturnType<typeof useToolSelection>;
  const config = { masterPrompt: '', tools: ['read_file', 'tradewind_start'], toolMode: 'selected' as const };
  function Fixture() {
    selection = useToolSelection(config, false, false);
    return null;
  }
  const root = createRoot(document.querySelector('main')!);
  try {
    await act(() => root.render(createElement(Fixture)));
    assert.equal(selection.catalogReady, true);
    assert.equal(selection.toolsChanged, true);
    assert.deepEqual(selection.toolGrants, {
      tools: ['read_file', 'framework_capability_tradewind'], toolMode: 'selected',
    });
    await act(() => selection.setCheckedTools(toggleCapabilitySelection(
      groupAgentTools(selection.allTools).capabilities[0], selection.checkedTools)));
    assert.deepEqual(selection.toolGrants, { tools: ['read_file'], toolMode: 'selected' });
  } finally {
    await act(() => root.unmount());
    dom.window.close();
    for (const key of Object.keys(globals)) {
      if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('只把可信框架工具组织为能力组', () => {
  const grouped = groupAgentTools(tools);
  assert.deepEqual(grouped.capabilities.map(group => ({
    id: group.id, names: group.tools.map(tool => tool.name),
  })), [{ id: 'tradewind', names: ['tradewind_start', 'tradewind_status'] }]);
  assert.deepEqual(grouped.standalone.map(tool => tool.name), ['read_file', 'custom_spoof']);
});

test('only catalog-owned delegation tools move out of Agent grant controls', () => {
  const managed = { ...tools[1], name: 'wait_delegation', managedBy: 'delegation' } as const;
  const custom = { ...tools[3], managedBy: 'delegation' } as const;
  const catalog = [...tools.slice(0, 3), managed, custom];
  const grouped = groupAgentTools(catalog);
  assert.deepEqual(grouped.managed, [managed]);
  assert.deepEqual(grouped.capabilities[0].tools.map(tool => tool.name), ['tradewind_start', 'tradewind_status']);
  assert.deepEqual(grouped.standalone.map(tool => tool.name), ['read_file', 'custom_spoof']);
  const historical = new Set(['tradewind_start', 'wait_delegation']);
  assert.deepEqual(normalizeCapabilitySelection(catalog, historical),
    new Set(['framework_capability_tradewind', 'wait_delegation']));
});

test('气旋保存时将旧勾选归一为包含后续工具的功能区开关', () => {
  const cycloneTools = tools.map(tool => tool.frameworkCapability
    ? { ...tool, frameworkCapability: { ...tool.frameworkCapability, id: 'cyclone' } } : tool);
  const group = groupAgentTools(cycloneTools).capabilities[0];
  const old = new Set(['read_file', 'tradewind_start']);
  const enabled = normalizeCapabilitySelection(cycloneTools, old);
  assert.deepEqual([...enabled].sort(), ['framework_capability_cyclone', 'read_file']);
  assert.deepEqual(normalizeCapabilitySelection(cycloneTools, new Set([...old, ...enabled])), enabled);
  assert.equal(getCapabilitySelectionState({ ...group, tools: [...group.tools,
    { ...group.tools[0], name: 'new_action' }] }, enabled), 'on');
  assert.deepEqual(toggleCapabilitySelection(group, enabled), new Set(['read_file']));
});

test('信风旧版逐项授权显示为已开启且可立即关闭', () => {
  const group = groupAgentTools(tools).capabilities[0];
  assert.equal(getCapabilitySelectionState(group, new Set()), 'off');
  assert.equal(getCapabilitySelectionState(group, new Set(['tradewind_start'])), 'on');
  assert.deepEqual(toggleCapabilitySelection(group, new Set(['tradewind_start'])), new Set());
});

test('能力组切换保留其他工具并以全组为单位开关', () => {
  const group = groupAgentTools(tools).capabilities[0];
  const enabled = toggleCapabilitySelection(group, new Set(['read_file']));
  assert.deepEqual([...enabled].sort(), ['framework_capability_tradewind', 'read_file']);
  const disabled = toggleCapabilitySelection(group, enabled);
  assert.deepEqual([...disabled], ['read_file']);
});

test('潮汐只保存稳定能力开关，旧版单项选择也可一次迁移', () => {
  const tideTools = tools.map(tool => tool.frameworkCapability
    ? { ...tool, frameworkCapability: { ...tool.frameworkCapability, id: 'tide' } } : tool);
  const group = groupAgentTools(tideTools).capabilities[0];
  const old = new Set(['read_file', 'tradewind_start']);
  assert.equal(getCapabilitySelectionState(group, old), 'on');
  const disabled = toggleCapabilitySelection(group, old);
  assert.deepEqual([...disabled], ['read_file']);
  const enabled = toggleCapabilitySelection(group, disabled);
  assert.deepEqual([...enabled].sort(), ['framework_capability_tide', 'read_file']);
  assert.deepEqual([...normalizeCapabilitySelection(tideTools, old)].sort(),
    ['framework_capability_tide', 'read_file']);
});

test('对流保留存量窄授权，重新开启时保存功能区开关', () => {
  const convectionTools = tools.map(tool => tool.frameworkCapability
    ? { ...tool, frameworkCapability: { ...tool.frameworkCapability, id: 'convection' } }
    : tool);
  const group = groupAgentTools(convectionTools).capabilities[0];
  const old = new Set(['read_file', 'tradewind_start']);
  assert.equal(getCapabilitySelectionState(group, old), 'on');
  assert.deepEqual(normalizeCapabilitySelection(convectionTools, old), old);
  const enabled = toggleCapabilitySelection(group, toggleCapabilitySelection(group, old));
  assert.deepEqual([...enabled].sort(), ['framework_capability_convection', 'read_file']);
  assert.deepEqual([...toggleCapabilitySelection(group, enabled)], ['read_file']);
});
