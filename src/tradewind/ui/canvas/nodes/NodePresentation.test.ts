import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LocaleProvider } from '../../../../i18n/LocaleContext';
import { NodeConversationAction, NodeHeading } from './NodePresentation';
import { ComposerDraftContext, createComposerDraftStore } from '../../workspace/composer-drafts';

test('unstarted workflows expose a disabled node entry instead of a usable conversation action', () => {
  const html = renderToStaticMarkup(createElement(LocaleProvider, null,
    createElement(NodeConversationAction, { available: false, onClick() {} })));
  assert.match(html, /disabled=""/);
  assert.match(html, /查看节点/);
  assert.doesNotMatch(html, /查看节点会话/);
});

test('a live or archived conversation entry is enabled and identifies its action', () => {
  const html = renderToStaticMarkup(createElement(LocaleProvider, null,
    createElement(NodeConversationAction, { available: true, onClick() {} })));
  assert.doesNotMatch(html, /disabled=/);
  assert.match(html, /查看节点会话/);
});

test('the conversation label surfaces unsent text only for the matching run and node', () => {
  const store = createComposerDraftStore();
  store.write({ workflowId: 'workflow', executionId: 'run', nodeId: 'meeting', surface: 'chair', text: 'A private draft' });
  const render = (executionId: string, nodeId: string) => renderToStaticMarkup(createElement(LocaleProvider, null,
    createElement(ComposerDraftContext.Provider, { value: store }, createElement(NodeConversationAction, {
      available: true, workflowId: 'workflow', executionId, nodeId, onClick() {},
    }))));
  assert.match(render('run', 'meeting'), /\[草稿\]/);
  assert.doesNotMatch(render('run-2', 'meeting'), /\[草稿\]/);
  assert.doesNotMatch(render('run', 'other-node'), /\[草稿\]/);
});

test('node headings distinguish role from the user-defined label', () => {
  for (const [type, role] of [['agent', '智能体'], ['meeting', '会议'], ['human-gate', '人工确认']]) {
    const html = renderToStaticMarkup(createElement(LocaleProvider, null,
      createElement(NodeHeading, { type, label: '核验来源' })));
    assert.match(html, new RegExp(role));
    assert.match(html, /核验来源/);
  }
});
