import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { get, type IncomingMessage } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Fastify from 'fastify';
import type { CollaborationActivity } from '../../../engine/collaboration/activity-contract.js';
import { CollaborationRouter } from '../../../engine/collaboration/router.js';
import { installHumanIdentityPort } from '../../../routes/collaboration-context.js';
import { installFrameworkErrorHandler } from '../../../routes/error-handler.js';
import { createMonsoonFeature } from './factory.js';
import { monsoonRoutes } from './routes.js';

test('collaboration activity streams durable public snapshots for the requested session', { timeout: 5_000 }, async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-monsoon-activity-'));
  const app = Fastify();
  t.after(async () => { await app.close(); await fs.rm(dataDir, { recursive: true, force: true }); });
  installFrameworkErrorHandler(app);
  installHumanIdentityPort(app, { resolve: request => ({
    id: 'local-human', enabledFeatures: ['monsoon', 'cyclone'],
    permissions: request.headers['x-fixture-no-observe'] ? [] : ['observe'],
  }) });
  const owner = { agentId: 'agent-a', sessionId: 'session-a' };
  const scope = { ...owner, feature: 'monsoon' };
  const timestamp = '2026-11-20T08:00:00.000Z';
  const dispatched = {
    id: 'activity-a', collaborationId: 'delegation-a', timestamp, sequence: 1, stage: 'dispatched',
    source: { feature: 'monsoon', title: '季风', role: 'agent' },
    target: { feature: 'cyclone', title: '气旋', role: 'coordinator' },
  } satisfies CollaborationActivity;
  const delivered = { ...dispatched, id: 'activity-b', sequence: 2, stage: 'delivery',
    source: dispatched.target, target: dispatched.source, receiptCount: 1,
    text: 'private model report', receiptIds: ['private-receipt'],
  } as const;
  let items: CollaborationActivity[] = [dispatched, {
    ...dispatched, id: 'hidden-event', target: { feature: 'tradewind', title: '信风', role: 'coordinator' },
  }];
  const listeners = new Set<() => void>();
  let firstRelease: () => void = () => {};
  const firstDisconnected = new Promise<void>(resolve => { firstRelease = resolve; });
  const router = new CollaborationRouter();
  const feature = createMonsoonFeature({ dataDir,
    collaborationActivity: { open: (input, context) => router.activity.open(input, context) },
  });
  router.register(feature.module);
  router.activity.registerSource('fixture', {
    async list(input) { assert.deepEqual(input, scope); return items; },
    subscribe(input, changed) {
      assert.deepEqual(input, scope);
      listeners.add(changed);
      return () => { listeners.delete(changed); firstRelease(); };
    },
  });
  await feature.sessions.create({
    id: owner.sessionId, agentId: owner.agentId, agentName: 'A', title: 'Activity test',
    messages: [], model: 'fixture', systemPrompt: '', createdAt: timestamp, updatedAt: timestamp,
  });
  await app.register(monsoonRoutes, { prefix: '/api/conversation', feature, router });
  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  const endpoint = '/api/conversation/collaboration-activity';
  const route = `${endpoint}?agentId=${owner.agentId}&sessionId=${owner.sessionId}`;
  assert.equal((await app.inject({ url: route, headers: { 'x-fixture-no-observe': '1' } })).statusCode, 403);
  assert.equal((await app.inject(`${endpoint}?agentId=another-agent&sessionId=${owner.sessionId}`)).statusCode, 404);
  assert.equal((await app.inject(`${endpoint}?agentId=${owner.agentId}&sessionId=%2E%2E`)).statusCode, 400);
  assert.equal(listeners.size, 0);

  const live = await connect(address + route);
  assert.deepEqual(await live.frame(), { events: [dispatched] });
  assert.equal(listeners.size, 1);

  items = [...items, delivered];
  for (const listener of listeners) listener();
  const { text: _privateText, receiptIds: _privateReceipts, ...publicDelivery } = delivered;
  const expected = { events: [dispatched, publicDelivery] };
  assert.deepEqual(await live.frame(), expected);
  live.cancel();
  await firstDisconnected;
  assert.equal(listeners.size, 0);

  const reopened = await connect(address + route);
  assert.deepEqual(await reopened.frame(), expected);
  await app.close();
  assert.equal(listeners.size, 0);
  assert.equal((await reopened.read()).done, true);
});

async function connect(url: string) {
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const request = get(url, { agent: false, signal: AbortSignal.timeout(4000) }, resolve);
    request.once('error', reject);
  });
  assert.equal(response.statusCode, 200);
  assert.match(response.headers['content-type'] ?? '', /text\/event-stream/);
  const reader = response[Symbol.asyncIterator]();
  const decoder = new TextDecoder();
  let pending = '';
  return {
    async frame(): Promise<unknown> {
      while (!pending.includes('\n\n')) {
        const { done, value } = await reader.next();
        assert.equal(done, false);
        pending += decoder.decode(value, { stream: true });
      }
      const end = pending.indexOf('\n\n');
      const message = pending.slice(0, end);
      pending = pending.slice(end + 2);
      assert.match(message, /^data: /);
      return JSON.parse(message.slice(6));
    },
    cancel: () => response.destroy(),
    read: () => reader.next(),
  };
}
