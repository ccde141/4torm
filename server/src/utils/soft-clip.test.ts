import assert from 'node:assert/strict';
import test from 'node:test';
import { softClipText } from './soft-clip.js';

const family = '👨‍👩‍👧‍👦';

test('soft clipping preserves short text and exact UTF-16 budgets', () => {
  for (const text of ['', 'hello', '中文 😀', family, 'e\u0301']) {
    assert.equal(softClipText(text, text.length), text);
    assert.equal(softClipText(text, text.length + 1, 'tail'), text);
    assert.equal(softClipText(text, 0), '');
  }
  assert.equal(softClipText('abcdefghijkl', 5), 'abcde');
  assert.equal(softClipText('abcdefghijkl', 5, 'tail'), 'hijkl');
});

test('soft clipping keeps emoji, ZWJ families and combining marks whole at every cut', () => {
  for (const cluster of ['😀', family, '👍🏽', '🇨🇳', 'e\u0301']) {
    const text = 'start' + cluster + 'finish';
    const boundaries = [0, ...[...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)]
      .map(part => part.index + part.segment.length)];
    for (let limit = 0; limit <= text.length; limit++) {
      const head = softClipText(text, limit);
      const tail = softClipText(text, limit, 'tail');
      assert.ok(head.length <= limit && tail.length <= limit);
      assert.ok(boundaries.includes(head.length), `prefix cut ${limit} splits ${cluster}`);
      assert.ok(boundaries.includes(text.length - tail.length), `suffix cut ${limit} splits ${cluster}`);
    }
  }
});

test('soft clipping prefers nearby paragraph, line, sentence and word boundaries', () => {
  assert.equal(softClipText('a'.repeat(78) + '\n\n' + 'b'.repeat(50), 100), 'a'.repeat(78) + '\n\n');
  assert.equal(softClipText('a'.repeat(80) + '\n' + 'b'.repeat(50), 100), 'a'.repeat(80) + '\n');
  assert.equal(softClipText('a'.repeat(85) + '。' + 'b'.repeat(50), 100), 'a'.repeat(85) + '。');
  assert.equal(softClipText('a'.repeat(90) + ' wordMoreText', 96), 'a'.repeat(90) + ' ');
  assert.equal(softClipText('a'.repeat(80) + ' earlier. sentenceMore', 100), 'a'.repeat(80) + ' earlier.');
  assert.equal(softClipText('x'.repeat(30) + '\n' + 'y'.repeat(80), 100, 'tail'), 'y'.repeat(80));
});

test('soft clipping falls back to a grapheme boundary when no nearby text break fits', () => {
  const text = 'start\n' + 'x'.repeat(150);
  assert.equal(softClipText(text, 100), text.slice(0, 100));
  assert.equal(softClipText(family + 'tail', 2), '');
  assert.equal(softClipText('head' + family, 2, 'tail'), '');
});
