import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { act, createElement, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { MeetingChairMessage, MeetingMessage } from './meeting-client';
import { useMeetingStreamFrames } from './useMeetingStreamFrames';

test('meeting coalesces one paint while keeping public, chair and minutes drafts separate', async t => {
  const dom = new JSDOM('<main></main>', { pretendToBeVisual: true });
  const callbacks = new Map<number, FrameRequestCallback>();
  let frame = 0;
  const env = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: (callback: FrameRequestCallback) => { callbacks.set(++frame, callback); return frame; },
    cancelAnimationFrame: (id: number) => { callbacks.delete(id); },
  };
  for (const [name, value] of Object.entries(env)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => old ? Object.defineProperty(globalThis, name, old) : Reflect.deleteProperty(globalThis, name));
  }
  let stream!: ReturnType<typeof useMeetingStreamFrames>;
  let publicMessages!: MeetingMessage[];
  let chairMessages!: MeetingChairMessage[];
  function Fixture() {
    const [publicDrafts, setPublicDrafts] = useState<MeetingMessage[]>([
      { speaker: '同一工位', content: '上一轮', timestamp: 1 },
      { speaker: '同一工位', content: '', streaming: true, timestamp: 2 },
    ]);
    const [chairDrafts, setChairDrafts] = useState<MeetingChairMessage[]>([{ role: 'assistant', content: '' }]);
    stream = useMeetingStreamFrames(setPublicDrafts, setChairDrafts);
    publicMessages = publicDrafts;
    chairMessages = chairDrafts;
    return null;
  }
  const root = createRoot(dom.window.document.querySelector('main')!);
  try {
    await act(async () => root.render(createElement(Fixture)));
    stream.publicStreamRef.current.currentLabel = '同一工位';
    stream.publicStreamRef.current.streamContent = '第一段';
    stream.scheduleStreamFrame('public');
    stream.publicStreamRef.current.streamContent += '第二段';
    stream.scheduleStreamFrame('public');
    stream.chairStreamRef.current.streamContent = '私聊';
    stream.chairStreamRef.current.reasoningContent = '准备';
    stream.scheduleStreamFrame('chair');
    stream.summaryStreamRef.current = '纪要';
    stream.scheduleStreamFrame('summary');
    assert.equal(callbacks.size, 1);
    assert.equal(publicMessages.length, 2);
    assert.equal(chairMessages[0].content, '');
    const pending = callbacks.get(frame)!;
    await act(async () => pending(10));
    assert.deepEqual(publicMessages.map(message => message.content), ['上一轮', '第一段第二段', '纪要']);
    assert.deepEqual(chairMessages, [{ role: 'assistant', content: '私聊', reasoningContent: '准备' }]);
    stream.scheduleStreamFrame('public');
    assert.equal(callbacks.size, 1);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
  }
  assert.equal(callbacks.size, 0);
});
