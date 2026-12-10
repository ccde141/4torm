import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { cycloneCoordinatorRoutes } from './cyclone-coordinator.js';
import { installHumanIdentityPort } from './collaboration-context.js';
import { installFrameworkErrorHandler } from './error-handler.js';
import type { DelegationRecord } from '../engine/delegation/public.js';
import type { CoordinatorTraceNotice } from '../modules/cyclone/public.js';

test('read-only stream sends only the requested coordinator, resumes with a snapshot and unsubscribes', { timeout: 10_000 }, async t => {
  const id = `d-${'1'.repeat(64)}`;
  const record = { id, feature: 'cyclone', owner: { agentId: 'a', sessionId: 's' }, revision: 1,
    status: 'running', objective: '来源交办', commands: [], reports: [], events: [], handoffs: [], toolResults: [] } as unknown as DelegationRecord;
  const listeners = new Set<(notice: CoordinatorTraceNotice) => void>();
  let traceReads = 0;
  const app = Fastify();
  installFrameworkErrorHandler(app);
  installHumanIdentityPort(app, { resolve: request => ({ id: 'human', enabledFeatures:
    request.headers['x-hidden'] ? ['cyclone'] : ['cyclone', 'monsoon'], permissions: ['observe'] }) });
  await app.register(cycloneCoordinatorRoutes, { observation: { list: async () => [record], read: async () => record },
    router: { invoke: async () => assert.fail('stream must not read Monsoon') }, trace: {
      read: async () => { traceReads++; return { id, revision: 0, truncated: false, entries: [] }; },
      subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    } });
  const origin = await app.listen({ host: '127.0.0.1', port: 0 }); t.after(() => app.close());
  assert.equal((await fetch(`${origin}/coordinator/calls/${id}/stream`, { headers: { 'x-hidden': 'yes' } })).status, 404);
  assert.equal(traceReads, 0);
  const controller = new AbortController(); t.after(() => controller.abort());
  const response = await fetch(`${origin}/coordinator/calls/${id}/stream`, { signal: controller.signal });
  const reader = response.body!.getReader(); const decoder = new TextDecoder();
  let buffer = '';
  async function next() {
    while (!buffer.includes('\n\n')) buffer += decoder.decode((await reader.read()).value, { stream: true });
    const index = buffer.indexOf('\n\n'); const frame = buffer.slice(0, index); buffer = buffer.slice(index + 2);
    return JSON.parse(frame.slice(6));
  }
  assert.equal((await next()).record.objective, '来源交办');
  for (const listener of listeners) {
    listener({ type: 'record', record: { ...record, id: `d-${'2'.repeat(64)}`, objective: 'other source' } });
    listener({ type: 'trace', trace: { id, revision: 1, truncated: false,
      entries: [{ seq: 1, generation: 1, timestamp: '2026-12-01', type: 'reasoning', text: '正在核查' }] }, firstSeq: 1 });
  }
  assert.equal((await next()).trace.entries[0].text, '正在核查');
  for (const listener of listeners) listener({ type: 'record', record: { ...record, revision: 2, status: 'delivery' } });
  assert.equal((await next()).record.status, 'delivery');
  await reader.cancel(); controller.abort();
  const deadline = Date.now() + 5_000;
  while (listeners.size && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(listeners.size, 0);
});
