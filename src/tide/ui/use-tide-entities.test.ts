import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { useTideEntities } from './use-tide-entities';
import type { TideTask } from '../../api/tide';

test('an independent task list can refresh, and never replaces exact detail during a central probe failure', async t => {
  const dom = new JSDOM('<main></main>', { url: 'http://localhost' });
  const env = { window: dom.window, document: dom.window.document, location: dom.window.location,
    IS_REACT_ACT_ENVIRONMENT: true };
  for (const [key, value] of Object.entries(env)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : Reflect.deleteProperty(globalThis, key));
  }
  const task: TideTask = { id: 'task-a', agentId: 'agent-a', name: 'old', schedule: 'daily 08:00', prompt: 'old',
    repeatCount: -1, pushMode: 'accumulate', windowN: 2, selfLoop: false, consecutiveErrors: 0,
    enabled: false, createdAt: '2026-10-21T00:00:00Z' };
  let listItem = task, detail = task, unavailable = false;
  let pending = Promise.withResolvers<Response>();
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    const path = new URL(input, 'http://localhost').pathname;
    if (path === '/api/agents') return Response.json([{ id: task.agentId, updatedAt: task.createdAt }]);
    if (path === '/api/tide/tasks') return Response.json([listItem]);
    if (path === `/api/tide/task/${task.id}`) return pending.promise;
    if (path === '/api/collaboration/observe') {
      return unavailable ? Response.json({ error: 'probe unavailable' }, { status: 503 }) : Response.json({ items: [] });
    }
    return Response.json([]);
  });
  let view!: ReturnType<typeof useTideEntities>;
  function Fixture() { view = useTideEntities(false); return null; }
  const root = createRoot(dom.window.document.querySelector('main')!);
  try {
    await act(async () => root.render(createElement(Fixture)));
    await act(async () => view.openTask(task));
    assert.equal(view.selectedTask, null, 'the list entry is insufficient to open an editable form');
    await act(async () => pending.resolve(Response.json({ task: detail, recent: [] })));
    assert.equal(view.selectedTask?.name, 'old');
    listItem = { ...task, name: 'new list label' };
    detail = { ...task, name: 'latest exact detail', enabled: true };
    unavailable = true;
    pending = Promise.withResolvers<Response>();
    await act(async () => {
      pending.resolve(Response.json({ task: detail, recent: [] }));
      await Promise.all([view.refresh(), view.refreshTask()]);
    });
    assert.equal(view.tasks[0]?.name, 'new list label');
    assert.equal(view.selectedTask?.name, 'latest exact detail');
    assert.equal(view.selectedTask?.enabled, true);
    assert.match(view.error ?? '', /probe unavailable/);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
  }
});
