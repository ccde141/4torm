import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LocaleContext } from '../../i18n/locale-context';
import { resolveMessage, type Locale } from '../../i18n/locale';
import type { ProviderEntry } from '../../llm';
import { ModelCapabilityPanel } from './ModelCapabilityPanel';

const provider: ProviderEntry = {
  id: 'fixture', label: 'Fixture', baseUrl: 'http://fixture.invalid/v1', apiKey: '',
  models: ['chat', 'messages', 'invalid', '__proto__'],
  modelReasoningHistory: { chat: 'auto' },
  modelRuntime: {
    chat: {
      protocol: 'openai-chat-completions', toolFormat: 'native', toolEvidence: 'unverified',
      reasoningHistory: 'reasoning_content', configuredTransport: 'anthropic-messages',
    },
    messages: {
      protocol: 'anthropic-messages', toolFormat: 'text', toolEvidence: 'text-required',
      reasoningHistory: 'anthropic_thinking',
    },
    invalid: {
      protocol: 'openai-chat-completions', toolFormat: 'native', toolEvidence: 'native-confirmed',
      reasoningHistory: 'invalid',
    },
  },
};

function renderRows(locale: Locale, value = provider) {
  const noop = () => {};
  const markup = renderToStaticMarkup(createElement(LocaleContext.Provider, {
    value: { locale, setLocale: noop, t: (key, values) => resolveMessage(locale, key, values) },
  }, createElement(ModelCapabilityPanel, {
    provider: value, probing: new Set<string>(), messages: {}, onProbe: noop, onRemove: noop, onRefresh: noop,
  })));
  return new JSDOM(markup).window.document.querySelectorAll('.provider-capability-row');
}

test('model rows show the backend effective formats and keep the original configured fallback visible', () => {
  const [chat, messages, invalid, missing] = renderRows('zh-CN');
  const values = (row: Element) => [...row.querySelectorAll('dd')].map(cell => cell.textContent);
  assert.deepEqual(values(chat), ['OpenAI Chat Completions已从 anthropic-messages 回退', '原生工具默认 · 未探测', 'reasoning_content']);
  assert.equal(chat.querySelector('dd code')?.textContent, 'reasoning_content');
  assert.deepEqual(values(messages), ['Anthropic Messages', '文本工具已探测', 'Anthropic 思考块']);
  assert.ok(values(invalid).includes('配置无效'));
  assert.match(invalid.querySelector('summary')?.textContent ?? '', /配置无效/);
  for (const row of [chat, messages, invalid]) {
    const details = row.querySelector('details');
    assert.ok(details);
    assert.equal(details.open, false);
    assert.equal(details.querySelector('input'), null);
  }
  assert.equal(missing.querySelector('dl'), null);
  assert.match(missing.textContent ?? '', /运行配置暂不可用/);
});

test('readback is localized and remains explicit with an older server response', () => {
  const [chat] = renderRows('en-US');
  assert.equal(chat.querySelector('dl')?.getAttribute('aria-label'), 'Effective model configuration');
  assert.match(chat.textContent ?? '', /Reasoning replay/);
  const [legacy] = renderRows('en-US', { ...provider, modelRuntime: undefined });
  assert.match(legacy.textContent ?? '', /Runtime configuration unavailable/);
  assert.equal(legacy.querySelector('dl'), null);
});
