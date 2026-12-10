import test from 'node:test';
import assert from 'node:assert/strict';
import { tideEn, tideZh } from './tide-messages';
import { tradewindChatEn, tradewindChatZh } from './tradewind-chat-messages';
import {
  DEFAULT_LOCALE,
  LOCALE_STORAGE_KEY,
  normalizeLocale,
  readStoredLocale,
  resolveMessage,
  writeStoredLocale,
} from './locale';

test('locale defaults to Chinese and accepts only supported values', () => {
  assert.equal(DEFAULT_LOCALE, 'zh-CN');
  assert.equal(normalizeLocale('en-US'), 'en-US');
  assert.equal(normalizeLocale('zh-CN'), 'zh-CN');
  assert.equal(normalizeLocale('fr-FR'), DEFAULT_LOCALE);
  assert.equal(normalizeLocale(null), DEFAULT_LOCALE);
});

test('locale storage is isolated from business data', () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };

  writeStoredLocale(storage, 'en-US');
  assert.equal(values.get(LOCALE_STORAGE_KEY), 'en-US');
  assert.equal(readStoredLocale(storage), 'en-US');
});

test('missing English messages fall back to Chinese without hiding the key', () => {
  assert.equal(resolveMessage('en-US', 'nav.console'), 'Console');
  assert.equal(resolveMessage('en-US', 'missing.key'), 'missing.key');
  assert.equal(resolveMessage('zh-CN', 'nav.console'), '控制台');
});

test('messages interpolate named UI values without changing user content', () => {
  assert.equal(resolveMessage('en-US', 'memory.prompt', { agent: '研究员 A' }), 'What should 研究员 A remember?');
  assert.equal(resolveMessage('zh-CN', 'memory.prompt', { agent: 'Alice' }), '想让 Alice 记住什么？');
});

test('chat activity messages translate presentation while preserving tool identifiers', () => {
  assert.equal(resolveMessage('en-US', 'chat.tool.running', { tool: 'write_file' }), 'Running write_file');
  assert.equal(resolveMessage('zh-CN', 'chat.tool.running', { tool: 'write_file' }), '正在执行 write_file');
});

test('Tradewind and Tide stream phrases use the complete short bilingual pools', () => {
  const pools = [
    { zh: tradewindChatZh, en: tradewindChatEn, prefix: 'tradewind.chat.feedback.',
      sizes: { 'waiting.fast.': 7, 'waiting.slow.': 7, 'reasoning.': 7, 'writing.': 2 } },
    { zh: tideZh, en: tideEn, prefix: 'tide.stream.',
      sizes: { 'wait.fast.': 5, 'wait.slow.': 6, 'think.': 6, 'write.': 2 } },
  ];
  for (const { zh, en, prefix, sizes } of pools) {
    for (const [group, size] of Object.entries(sizes)) {
      const keys = Object.keys(zh).filter(key => key.startsWith(prefix + group));
      assert.equal(keys.length, size, prefix + group);
      for (const key of keys) {
        assert.match((zh as Record<string, string>)[key], /^\p{Script=Han}{5}…$/u, key);
        assert.match((en as Record<string, string>)[key], /^[\p{Script=Latin}’'-]+(?: [\p{Script=Latin}’'-]+){1,2}…$/u, key);
      }
    }
  }
});
