import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { CollaborationProbeItem } from '../../../api/collaboration';
import { useExecution } from './useExecution';

test('rootless observations keep checking a verified origin until it terminates, then adopt the replacement gate', async t => {
  const dom = new JSDOM('<main></main>', { url: 'http://localhost', pretendToBeVisual: true });
  const env = { window: dom.window, document: dom.window.document, location: dom.window.location,
    CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true };
  for (const [key, value] of Object.entries(env)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : Reflect.deleteProperty(globalThis, key));
  }
  t.mock.timers.enable({ apis: ['setInterval'] });
  const origin = { title: 'Workflow', operationId: 'workflow-a', runId: 'origin' };
  const replacement = { ...origin, runId: 'replacement', status: 'waiting' as const };
  const gate = { operationId: 'gate-a', parentOperationId: origin.operationId, title: 'Gate',
    phase: 'human-gate', status: 'waiting' as const };
  let catalog: CollaborationProbeItem[] = [];
  let resultStatus: CollaborationProbeItem['status'] = 'running';
  const reads: string[] = [], stops: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
    const path = new URL(input, 'http://localhost').pathname;
    if (path.endsWith('/stream')) return new Response(new ReadableStream());
    if (path.endsWith('/observe')) return Response.json({ items: catalog });
    if (path.endsWith('/operation')) {
      const { runId } = JSON.parse(String(init?.body));
      reads.push(runId);
      return Response.json(runId === origin.runId ? { ...origin, status: resultStatus } : replacement);
    }
    if (path.endsWith('/invoke')) {
      const { method, input } = JSON.parse(String(init?.body));
      if (method === 'stopWorkflow') { stops.push(input.executionId); return Response.json({ ok: true }); }
      return Response.json({ ...origin, executionId: origin.runId });
    }
    return Response.json({});
  });
  let view!: ReturnType<typeof useExecution>;
  function Fixture() { view = useExecution(origin.operationId); return null; }
  const root = createRoot(dom.window.document.querySelector('main')!);
  try {
    await act(async () => root.render(createElement(Fixture)));
    await act(async () => { await view.start(origin.operationId); });
    assert.deepEqual(reads, ['origin']);
    assert.equal(view.running, true);

    resultStatus = 'crashed';
    await act(async () => t.mock.timers.tick(1000));
    assert.deepEqual(reads, ['origin', 'origin']);
    assert.equal(view.phase, 'interrupted');
    assert.equal(view.running, false);

    catalog = [replacement, gate];
    await act(async () => t.mock.timers.tick(1000));
    assert.equal(view.executionId, replacement.runId);
    assert.deepEqual(view.probes, catalog);
    await act(async () => view.stop());
    assert.deepEqual(stops, [replacement.runId]);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
  }
});
