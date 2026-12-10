import assert from 'node:assert/strict';
import test from 'node:test';
import { readFinalDeliveryPages } from './final-delivery-data';

test('formatted deliveries reassemble consistent pages and retain each envelope', async () => {
  const entries = [
    { source: 'reviewer', timestamp: '2026-11-25T01:02:03Z', content: `## Report\n${'核对'.repeat(9_000)}` },
    { source: 'writer', content: '[Report](https://example.test/summary)' },
  ];
  const raw = JSON.stringify(entries, null, 2);
  const pageLength = 16_384;
  const revision = 'a'.repeat(64);
  const calls: Array<[number, string | undefined]> = [];
  const result = await readFinalDeliveryPages(async (offset, expectedRevision) => {
    calls.push([offset, expectedRevision]);
    const end = Math.min(raw.length, offset + pageLength);
    return { text: raw.slice(offset, end), revision, totalChars: raw.length,
      ...(end < raw.length ? { nextOffset: end } : {}) };
  });
  assert.deepEqual(result, entries);
  assert.deepEqual(calls, [[0, undefined], [pageLength, revision]]);
});

test('formatted delivery assembly rejects mixed revisions and keeps large archives paged', async () => {
  const changed = await readFinalDeliveryPages(async offset => offset === 0
    ? { text: '[', revision: 'old', totalChars: 2, nextOffset: 1 }
    : { text: ']', revision: 'new', totalChars: 2 });
  assert.equal(changed, null);

  const large = await readFinalDeliveryPages(async offset => {
    assert.equal(offset, 0);
    return { text: '[', revision: 'large', totalChars: 200_000, nextOffset: 1 };
  });
  assert.equal(large, null);
});
