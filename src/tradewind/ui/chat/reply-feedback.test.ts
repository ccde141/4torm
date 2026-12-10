import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LocaleProvider } from '../../../i18n/LocaleContext';
import { TradewindReplyStatus } from './TradewindReplyStatus';
import { advanceReplyFeedback, reportedReplyStart } from './reply-feedback';

test('one phase clock survives new chunks and resets for the next tool', () => {
  const first = advanceReplyFeedback(undefined, { phase: 'tool-preparing', startedAt: 1000, tool: 'read_file', argumentChars: 40 });
  const more = advanceReplyFeedback(first, { phase: 'tool-preparing', startedAt: 2000, tool: 'read_file', argumentChars: 80 });
  assert.deepEqual(more, { ...first, argumentChars: 80 });
  assert.equal(advanceReplyFeedback(more, { phase: 'tool-preparing', tool: 'read_file', argumentChars: 80 }), more);
  assert.equal(advanceReplyFeedback(more, { phase: 'tool-exec', startedAt: 3000, tool: 'read_file' }).startedAt, 3000);
  assert.equal(advanceReplyFeedback(more, { phase: 'tool-preparing', startedAt: 4000, tool: 'exec' }).startedAt, 4000);
});

test('missing observation or invalid heartbeat leaves elapsed time unknown', () => {
  assert.equal(reportedReplyStart(9000, 3750), 5250);
  assert.equal(reportedReplyStart(undefined, 3750), undefined);
  assert.equal(reportedReplyStart(9000, -5), undefined);
});

test('Tradewind keeps the writing phase but rotates its phrase during the same stream', t => {
  let now = 11_000;
  t.mock.method(Date, 'now', () => now);
  const feedback = { phase: 'streaming', startedAt: 10_000 } as const;
  const render = () => renderToStaticMarkup(createElement(LocaleProvider, null,
    createElement(TradewindReplyStatus, { label: 'Writing', feedback, className: 'reply' })));
  const opening = render().match(/(?:写交付清单|贴下游标签)…/)?.[0];
  assert.ok(opening);

  now = 16_000;
  const continued = render();
  assert.match(continued, /输出正文 · 6s/);
  assert.match(continued, /stream-feedback__copy--rotate/);
  assert.notEqual(continued.match(/(?:写交付清单|贴下游标签)…/)?.[0], opening);
});
