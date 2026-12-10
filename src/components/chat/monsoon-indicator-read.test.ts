import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { act, createElement, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import type { CollaborationStatus } from '../../api/collaboration';
import type { Agent } from '../../types';
import { useMonsoonIndicatorRead } from './useMonsoonIndicatorRead';

test('an acknowledgement survives a late list response and only changed Agents refresh between periodic reads', async t => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
  const globals = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true };
  const original = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  Object.assign(globalThis, globals);
  t.after(() => {
    dom.window.close();
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  const time = '2026-01-01T00:00:00Z';
  const readAt = '2026-01-01T00:00:05Z';
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse(time) + 3600000 });
  let monotonic = 50;
  t.mock.method(performance, 'now', () => monotonic);
  const agents = [{ id: 'agent-a' }, { id: 'agent-b' }] as Agent[];
  const rows = (agentId: string) => Response.json([{ agentId, id: agentId + '-session', lastReadAt: time, unreadCount: 1 }]);
  const pending = Promise.withResolvers<Response>();
  const loads: string[] = [];
  let status: CollaborationStatus = 'running';
  t.mock.method(globalThis, 'fetch', async (request: string) => {
    if (request.endsWith('/observe')) return Response.json({ revision: status, observedAt: readAt, truncated: false, items: [
      { operationId: 'agent-b-session', runId: 'new', agentId: 'agent-b', status, updatedAt: time },
    ] });
    const agentId = request.split('/').at(-1)!;
    loads.push(agentId);
    return agentId === 'agent-b' && loads.length === 2 ? pending.promise : rows(agentId);
  });
  let state!: ReturnType<typeof useMonsoonIndicatorRead>;
  function Fixture() {
    const snapshot = useMonsoonIndicatorRead(true, agents);
    useEffect(() => { state = snapshot; }, [snapshot]);
    return null;
  }
  const root = createRoot(dom.window.document.querySelector('#root')!);
  const flush = () => new Promise<void>(resolve => setImmediate(resolve));
  try {
    await act(async () => { root.render(createElement(Fixture)); await flush(); });
    assert.deepEqual(loads, ['agent-a', 'agent-b']);
    await act(async () => {
      state.onSessionRead('agent-b', 'agent-b-session', { lastReadAt: readAt, unreadCount: 0 });
      pending.resolve(rows('agent-b'));
      await flush();
    });
    assert.equal(state.sessionsByAgent.get('agent-b')?.[0].lastReadAt, readAt);
    await act(async () => { t.mock.timers.tick(2000); await flush(); });
    assert.deepEqual(loads, ['agent-a', 'agent-b']);
    status = 'completed';
    await act(async () => { t.mock.timers.tick(2000); await flush(); });
    assert.deepEqual(loads, ['agent-a', 'agent-b', 'agent-b']);
    assert.equal(state.runsBySession.get('agent-b-session')?.status, 'completed');
    assert.equal(state.sessionsByAgent.get('agent-b')?.[0].unreadCount, 0);
    monotonic += 350;
    const cutoff = Date.parse(state.readBoundary('agent-b-session')!);
    assert.equal(cutoff, Date.parse(readAt) + 350, 'a later visible external reply can be acknowledged on server time');
    t.mock.timers.setTime(Date.parse(time) - 3600000);
    assert.equal(Date.parse(state.readBoundary('agent-b-session')!), cutoff, 'changing the wall clock cannot move the receipt');
  } finally { await act(async () => root.unmount()); }
});
