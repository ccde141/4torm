import assert from 'node:assert/strict';
import { setImmediate as nextTurn } from 'node:timers/promises';
import test from 'node:test';
import { readMonsoonEvents } from './sse-events';

function chunks(...parts: string[]): ReadableStream<Uint8Array> {
  const bytes = parts.map(part => new TextEncoder().encode(part));
  return new ReadableStream({
    start(controller) { for (const part of bytes) controller.enqueue(part); controller.close(); },
  });
}

test('parses comments, split frames and an unterminated final line in order', async () => {
  const stream = chunks(': connected\r\n\r\ndata: {"type":"tok',
    'en","content":"你"}\r\n\r\ndata: {"type":"done"}');
  const events = [];
  for await (const event of readMonsoonEvents(stream)) events.push(event);
  assert.deepEqual(events, [
    { type: 'token', content: '你' }, { type: 'done' },
  ]);
});

test('missing body and malformed event are explicit protocol errors', async () => {
  await assert.rejects(async () => {
    for await (const _ of readMonsoonEvents(null)) { /* consume */ }
  }, /响应体/);
  await assert.rejects(async () => {
    for await (const _ of readMonsoonEvents(chunks('data: {oops}\n\n'))) { /* consume */ }
  }, /SSE.*JSON/);
});

test('keeps a UTF-8 character intact across transport chunks', async () => {
  const bytes = new TextEncoder().encode('data: {"type":"token","content":"猫"}\n\n');
  const split = bytes.indexOf(0xe7) + 1;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes.slice(0, split));
      controller.enqueue(bytes.slice(split));
      controller.close();
    },
  });
  const events = [];
  for await (const event of readMonsoonEvents(body)) events.push(event);
  assert.deepEqual(events, [{ type: 'token', content: '猫' }]);
});

test('done ends consumption even when the transport stays open', async () => {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('data: {"type":"done"}\n\n'));
    },
    cancel() { cancelled = true; },
  });
  const events = [];
  for await (const event of readMonsoonEvents(body)) events.push(event);
  assert.deepEqual(events, [{ type: 'done' }]);
  assert.equal(cancelled, true);
});

test('new bytes invalidate a late quiet-stream probe even inside a split frame', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000 });
  let settle!: (value: Error) => void;
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let signal: AbortSignal | undefined;
  const stream = new ReadableStream<Uint8Array>({ start(value) { controller = value; } });
  const events = readMonsoonEvents(stream, lifetime => {
    signal = lifetime;
    return new Promise(resolve => { settle = resolve; });
  });
  const first = events.next();
  t.mock.timers.tick(15_000);
  controller.enqueue(new TextEncoder().encode('data: {"type":'));
  await nextTurn();
  settle(new Error('stale terminal check'));
  await nextTurn();
  controller.enqueue(new TextEncoder().encode('"done"}\n\n'));
  assert.deepEqual((await first).value, { type: 'done' });
  assert.equal((await events.next()).done, true);
  assert.equal(signal?.aborted, true);
});
