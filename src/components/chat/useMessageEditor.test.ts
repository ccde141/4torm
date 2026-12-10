import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { LocaleProvider } from '../../i18n/LocaleContext';
import { createLatestRequestGuard } from '../../lib/latest-request';
import type { ChatSession } from '../../store/chat';
import type { Agent, ChatMessage } from '../../types';
import { useMessageEditor } from './useMessageEditor';

test('editor guards late writes and keeps the draft on a revision conflict', async t => {
  const dom = new JSDOM('<main></main>', { url: 'http://localhost' });
  const env = { window: dom.window, document: dom.window.document, location: dom.window.location,
    IS_REACT_ACT_ENVIRONMENT: true };
  for (const [key, value] of Object.entries(env)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : Reflect.deleteProperty(globalThis, key));
  }
  const agent = { id: 'agent-a' } as Agent;
  const message = { id: 'message-a', role: 'user', content: 'original', timestamp: '2026-01-01T00:00:00Z' } as ChatMessage;
  const session = (id: string) => ({ id, agentId: agent.id, revision: 1, messages: [message] });
  const writes: Array<{ owner: string; message: string }> = [];
  let reply = Promise.withResolvers<Response>();
  t.mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
    const id = new URL(input, 'http://localhost').pathname.split('/').at(-1)!;
    if (init?.method !== 'PUT') return Response.json(session(id));
    writes.push({ owner: id, message: JSON.parse(String(init.body)).session.messages[0].content });
    return reply.promise;
  });
  const selected = createLatestRequestGuard();
  const applied: ChatSession[] = [];
  const root = createRoot(dom.window.document.querySelector('main')!);
  let view!: ReturnType<typeof useMessageEditor>;
  function Room({ id }: { id: string }) {
    view = useMessageEditor(id, agent, snapshot => applied.push(snapshot), selected.capture);
    return null;
  }
  const open = (id: string) => {
    selected.cancel();
    root.render(createElement(LocaleProvider, { children: createElement(Room, { id }) }));
  };
  try {
    await act(async () => open('session-a'));
    await act(async () => view.startEdit(message));
    await act(async () => view.setEditContent('A draft'));
    let saving!: Promise<void>;
    await act(async () => { saving = view.saveEdit(); });
    assert.deepEqual(writes, [{ owner: 'session-a', message: 'A draft' }]);
    assert.deepEqual(applied, []);
    await act(async () => open('session-b'));
    assert.equal(view.editingMsgId, null);
    await act(async () => {
      reply.resolve(Response.json({ ...session('session-a'), messages: [{ ...message, content: 'A draft' }] }));
      await saving;
    });
    assert.deepEqual(applied, []);

    reply = Promise.withResolvers<Response>();
    await act(async () => view.startEdit(message));
    await act(async () => view.setEditContent('B draft'));
    await act(async () => {
      reply.resolve(Response.json({ error: 'revision moved' }, { status: 409 }));
      await view.saveEdit();
    });
    assert.equal(view.editingMsgId, message.id);
    assert.equal(view.editContent, 'B draft');
    assert.ok(view.editError);
    assert.deepEqual(applied, []);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
  }
});
