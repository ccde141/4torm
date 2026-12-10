import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Fastify from 'fastify';
import type { DelegationRecord } from '../../../engine/delegation/public.js';
import { installHumanIdentityPort } from '../../../routes/collaboration-context.js';
import { installFrameworkErrorHandler } from '../../../routes/error-handler.js';
import { TradewindCoordinatorTrace } from '../runtime/coordinator-trace.js';
import { tradewindCoordinatorRoutes } from './coordinator-routes.js';

function fixtureRecord(index: number, status: DelegationRecord['status']): DelegationRecord {
  return {
    id: `d-${index.toString(16).padStart(64, '0')}`, feature: 'tradewind',
    owner: { agentId: 'editor', sessionId: 'source-room' }, objective: '整理发布流程',
    access: 'inspect', generation: 1, revision: 1, acknowledgedRevision: 0,
    status, commands: [], reports: [], events: [], toolResults: [], handoffs: [],
    createdAt: '2026-12-05T00:00:00.000Z', updatedAt: '2026-12-05T01:00:00.000Z',
  };
}

test('Tradewind coordinator reads only authorized calls, uses stable cursor and observes its own persisted trace',
  { timeout: 10_000 }, async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-tradewind-coordinator-view-'));
    const app = Fastify();
    const abort = new AbortController();
    t.after(async () => {
      abort.abort();
      await app.close();
      await fs.rm(dir, { recursive: true, force: true });
    });
    const first = fixtureRecord(1, 'running');
    const second = fixtureRecord(2, 'completed');
    const records = [first, second];
    const trace = new TradewindCoordinatorTrace(dir);
    installFrameworkErrorHandler(app);
    installHumanIdentityPort(app, { resolve: request => ({
      id: 'observer',
      enabledFeatures: request.headers['x-target-only'] ? ['tradewind'] : ['tradewind', 'monsoon'],
      permissions: request.headers['x-no-observe'] ? [] : ['observe'],
    }) });
    await app.register(tradewindCoordinatorRoutes, {
      prefix: '/api/tradewind', trace,
      observation: { list: async () => records, read: async (_feature, id) => records.find(item => item.id === id) ?? null },
      sourceTitle: async owner => owner.sessionId === 'source-room' ? '发布讨论' : undefined,
      recentRuns: async limit => ({ items: [{ limit }] }),
    });
    const calls = '/api/tradewind/coordinator/calls';
    assert.equal((await app.inject({ url: calls, headers: { 'x-no-observe': '1' } })).statusCode, 403);
    assert.deepEqual((await app.inject({ url: calls, headers: { 'x-target-only': '1' } })).json().items, []);
    assert.equal((await app.inject({ url: `${calls}/${first.id}`, headers: { 'x-target-only': '1' } })).statusCode, 404);
    assert.equal((await app.inject({ method: 'POST', url: `${calls}/${first.id}` })).statusCode, 404);
    assert.equal((await app.inject({ url: `${calls}?cursor=bad` })).statusCode, 400);
    const page = (await app.inject({ url: `${calls}?limit=1` })).json();
    assert.equal(page.items[0].sourceTitle, '发布讨论');
    assert.equal(page.items[0].id, first.id);
    assert.equal(page.activeCallId, first.id);
    assert.deepEqual(page.counts, { running: 1, pending: 0, delivered: 1 });
    const next = (await app.inject({ url: `${calls}?limit=1&cursor=${encodeURIComponent(page.nextCursor)}` })).json();
    assert.equal(next.items[0].id, second.id);
    assert.deepEqual((await app.inject({ url: '/api/tradewind/overview/runs?limit=7' })).json(), { items: [{ limit: 7 }] });
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    const response = await fetch(`${origin}${calls}/${first.id}/events`, { signal: abort.signal });
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    async function readFrame() {
      while (!buffer.includes('\n\n')) {
        const { done, value } = await reader.read();
        if (done) throw new Error('Observation closed before the next frame');
        buffer += decoder.decode(value, { stream: true });
      }
      const end = buffer.indexOf('\n\n');
      const raw = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      return JSON.parse(raw.slice(6));
    }
    assert.deepEqual(await readFrame(), { type: 'snapshot' });
    trace.changed(second);
    const turn = await trace.begin(first);
    assert.deepEqual(await readFrame(), { type: 'changed' });
    turn.emit({ type: 'reasoning', chunk: '核对运行记录' });
    await turn.finish();
    assert.deepEqual(await readFrame(), { type: 'changed' });
    const detail = (await app.inject({ url: `${calls}/${first.id}` })).json();
    assert.equal(detail.call.id, first.id);
    assert.deepEqual(detail.events.map((event: { type: string }) => event.type), ['reasoning']);
    assert.equal(detail.events[0].text, '核对运行记录');
    assert.deepEqual((await new TradewindCoordinatorTrace(dir).read(first.id)).map(event => event.type),
      ['turn', 'reasoning', 'finish']);
    await assert.rejects(trace.begin({ ...first, feature: 'cyclone' }));
    await reader.cancel();
  });
