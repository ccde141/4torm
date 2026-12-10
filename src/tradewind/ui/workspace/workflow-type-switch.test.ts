import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LocaleProvider } from '../../../i18n/LocaleContext';
import { WorkflowSidebar } from './WorkflowSidebar';

test('切换到空分类时，后台刷新不会显示首次加载提示', () => {
  const html = renderToStaticMarkup(createElement(LocaleProvider, { children: createElement(WorkflowSidebar, {
    items: [{ workflowId: 'strict', name: '严格依赖流程', workflowType: 'strict', nodeCount: 1,
      revision: 'r1', updatedAt: '2026-12-02T00:00:00Z' }],
    selectedId: 'strict', selectedType: 'handoff', loading: true, overview: false, onOverview() {},
    onSelect() {}, onTypeChange() {}, onCreate() {}, onDelete: async () => {},
  }) }));
  assert.doesNotMatch(html, /正在读取工作流/);
  assert.match(html, /还没有工作流/);
});
