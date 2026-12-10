import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { convectionEn, convectionZh } from '../../../i18n/convection-messages';

const read = (name: string) => fs.readFileSync(`src/convection/ui/pages/${name}`, 'utf8');

test('convection turn cards localize framework activity without changing message payloads', () => {
  const card = read('ConvectionTurnCard.tsx');
  assert.match(card, /useLocale/);
  assert.match(card, /convection\.turn\.preparing/);
  assert.match(card, /chat\.tool\.params/);
});

test('convection microcopy covers both packs with compact bilingual phrases', () => {
  const packs = { fast: 7, slow: 7, reason: 7, writing: 2 };
  for (const [name, size] of Object.entries(packs)) {
    const keys = Object.keys(convectionZh).filter(key => key.startsWith(`convection.stream.${name}`)) as (keyof typeof convectionZh)[];
    assert.equal(keys.length, size, name);
    for (const key of keys) {
      assert.match(convectionZh[key], /^\p{Script=Han}{5}…$/u, key);
      assert.match(convectionEn[key], /^\S+(?: \S+){1,2}…$/u, key);
    }
  }
});

test('convection meeting shell localizes controls while retaining stable speaker markers', () => {
  const page = [read('ConvectionPage.tsx'), read('useConvectionSessionRuntime.ts'), read('useConvectionTurns.ts')].join('\n');
  assert.match(page, /useLocale/);
  assert.match(page, /convection\.page\.rooms/);
  assert.match(page, /convection\.page\.publicPlaceholder/);
  assert.match(page, /m\.speaker === '人类'/);
  assert.match(page, /speaker: '系统'/);
});

test('a participant failure closes only that bubble while preserving received text and a localized failure state', () => {
  const page = read('convection-external-events.ts');
  assert.match(page, /event\.type === 'agent-failed'/);
  assert.match(page, /displayContent: item\.content/);
  assert.match(page, /execution: \{ status: 'failed'/);
  assert.match(read('ConvectionTurnCard.tsx'), /chat\.delegate\.failed/);
  assert.match(page, /streaming: false/);
});

test('compaction failures identify compaction and preserve the original meeting', () => {
  const page = read('useConvectionTurns.ts');
  const messages = fs.readFileSync('src/i18n/convection-messages.ts', 'utf8');
  assert.match(page, /mode === 'summary' \? 'convection\.page\.compactFailed'/);
  assert.match(messages, /摘要生成失败，原始记录已保留/);
  assert.doesNotMatch(messages, /摘要生成失败，已按「归档清空」处理/);
});
