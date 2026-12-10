import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { cycloneCoordinatorRoutes } from './cyclone-coordinator.js';
import { installHumanIdentityPort } from './collaboration-context.js';
import { installFrameworkErrorHandler } from './error-handler.js';
import type { DelegationRecord } from '../engine/delegation/public.js';

function record(index: number, status: DelegationRecord['status'] = 'running'): DelegationRecord {
  return { id: `d-${index.toString(16).padStart(64, '0')}`, feature: 'cyclone',
    owner: { agentId: 'agent-a', sessionId: 'session-a' }, objective: '整理资料', status,
    generation: 1, revision: 4, acknowledgedRevision: 0, createdAt: '2026-11-30T01:00:00Z', updatedAt: '2026-11-30T02:00:00Z',
    commands: [], reports: [{ id: 'report', kind: 'information', text: '正在校对', generation: 1, revision: 4,
      createdAt: '2026-11-30T02:00:00Z', receiptIds: [] }], events: [], toolResults: [], handoffs: [] };
}

test('coordinator observation rejects invalid inputs and unauthorized source features', async t => {
  const item = record(1);
  const app = Fastify();
  t.after(() => app.close());
  installFrameworkErrorHandler(app);
  installHumanIdentityPort(app, { resolve: request => ({ id: 'human', enabledFeatures:
    request.headers['x-source'] ? ['cyclone', 'monsoon'] : ['cyclone'],
    permissions: request.headers['x-observe'] ? ['observe'] : [] }) });
  let reads = 0;
  await app.register(cycloneCoordinatorRoutes, { prefix: '/api/cyclone', observation: {
    list: async () => { reads++; return [item]; }, read: async () => { reads++; return item; },
  }, router: { invoke: async () => [{ id: 'session-a', title: '来源会话' }] } });
  const route = '/api/cyclone/coordinator/calls';
  assert.equal((await app.inject({ url: route })).statusCode, 403);
  assert.equal(reads, 0);
  const headers = { 'x-observe': 'yes' };
  assert.equal((await app.inject({ url: `${route}?page=-1`, headers })).statusCode, 400);
  assert.equal((await app.inject({ url: `${route}/invalid`, headers })).statusCode, 400);
  assert.equal((await app.inject({ url: route, headers })).json().total, 0);
  assert.equal((await app.inject({ url: `${route}/${item.id}`, headers })).statusCode, 404);
  assert.equal((await app.inject({ method: 'POST', url: `${route}/${item.id}`, headers })).statusCode, 404);
});

test('list includes accepted history, accurate counts, source titles, bounded pages and read-only details', async t => {
  const records = Array.from({ length: 42 }, (_, i) => record(i, i < 2 ? 'running' : i < 4 ? 'question' : 'completed'));
  const before = JSON.stringify(records);
  const app = Fastify();
  t.after(() => app.close());
  let titleReads = 0;
  await app.register(cycloneCoordinatorRoutes, { prefix: '/api/cyclone', observation: {
    list: async () => records, read: async (_feature, id) => records.find(item => item.id === id) ?? null,
  }, router: { invoke: async () => { titleReads++; return [{ id: 'session-a', title: '资料核查' }]; } } });
  const route = '/api/cyclone/coordinator/calls';
  const first = (await app.inject({ url: route })).json();
  assert.equal(first.items.length, 40);
  assert.equal(first.total, 42);
  assert.deepEqual(first.counts, { working: 2, attention: 2, delivered: 38 });
  assert.equal(first.items[0].sourceTitle, '资料核查');
  assert.equal(titleReads, 1);
  assert.equal(first.items[0].commands, undefined);
  assert.equal((await app.inject({ url: `${route}?page=1` })).json().items.length, 2);
  const detail = (await app.inject({ url: `${route}/${records[0].id}` })).json();
  assert.equal(detail.reports[0].text, '正在校对');
  assert.equal(detail.acknowledgedRevision, undefined);
  assert.equal(JSON.stringify(records), before);
});

test('title failures are explicit without erasing retained call history', async t => {
  const app = Fastify();
  t.after(() => app.close());
  await app.register(cycloneCoordinatorRoutes, { observation: { list: async () => [record(1)], read: async () => null },
    router: { invoke: async () => { throw new Error('source unavailable'); } } });
  const result = (await app.inject({ url: '/coordinator/calls' })).json();
  assert.equal(result.items[0].sourceUnavailable, true);
  assert.equal(result.items[0].objective, '整理资料');
});
