import assert from 'node:assert/strict';
import test from 'node:test';
import { compactionUnavailable } from './monsoon-commands';

test('manual compaction is not offered as steering, an ask answer, or an image request', () => {
  const idle = { session: true, busy: false, compacting: false, images: false, history: true };
  assert.equal(compactionUnavailable(idle), undefined);
  for (const [change, reason] of [
    [{ session: false }, 'chat.page.commandSession'],
    [{ busy: true }, 'chat.page.commandBusy'],
    [{ compacting: true }, 'chat.page.commandCompacting'],
    [{ images: true }, 'chat.page.commandImages'],
    [{ history: false }, 'chat.page.commandEmpty'],
  ] as const) assert.equal(compactionUnavailable({ ...idle, ...change }), reason);
});
