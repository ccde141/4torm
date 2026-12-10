import assert from 'node:assert/strict';
import test from 'node:test';
import Fastify from 'fastify';
import { FeedbackEngine } from '../engine/feedback/public.js';
import { frameworkError } from '../engine/shared/framework-error.js';
import { installHumanIdentityPort } from './collaboration-context.js';
import { installFrameworkErrorHandler } from './error-handler.js';
import { feedbackRoutes } from './feedback.js';

test('HTTP feedback reads the exact observer scope and rejects injected or unresolved identities', async t => {
  const app = Fastify();
  t.after(() => app.close());
  installFrameworkErrorHandler(app);
  installHumanIdentityPort(app, {
    resolve: request => request.headers.authorization === 'fixture'
      ? { id: 'reader', enabledFeatures: ['source_area'], permissions: ['observe'] } : null,
  });
  const feedback = new FeedbackEngine();
  const calls: string[] = [];
  feedback.activity.registerSource('fixture', {
    async listByScope(scope) {
      calls.push(`${scope.feature}/${scope.actor.type}/${scope.actor.id}/${scope.scopeId}`);
      return [];
    },
    subscribeByScope: () => () => {},
  });
  feedback.bindOperations({
    async inspectOperation(feature, identity, context) {
      calls.push(`${feature}/${context.actor.id}/${identity.operationId}/${identity.runId}`);
      return { ...identity, status: 'completed', title: 'Verified run' };
    },
    subscribeOperation: () => undefined,
  });
  await app.register(feedbackRoutes, { prefix: '/api/feedback', feedback });

  const headers = { authorization: 'fixture', 'x-actor-id': 'spoofed' };
  const payload = { feature: 'source_area', scopeId: 'scope-a' };
  const authorized = await app.inject({ method: 'POST', url: '/api/feedback/activity', headers, payload });
  assert.equal(authorized.statusCode, 200);
  assert.deepEqual(authorized.json(), { events: [] });
  const operation = { feature: 'source_area', operationId: 'operation-a', runId: 'run-a' };
  const exact = await app.inject({ method: 'POST', url: '/api/feedback/operation', headers, payload: operation });
  assert.equal(exact.statusCode, 200);
  assert.deepEqual(exact.json(), { ...operation, status: 'completed', title: 'Verified run' });
  const unresolved = await app.inject({ method: 'POST', url: '/api/feedback/activity', payload });
  assert.equal(unresolved.statusCode, 403);
  assert.equal(unresolved.json().errorCode, 'HUMAN_IDENTITY_UNAVAILABLE');
  const injected = await app.inject({ method: 'POST', url: '/api/feedback/activity', headers,
    payload: { ...payload, actor: { type: 'human', id: 'spoofed' } } });
  assert.equal(injected.statusCode, 400);
  const unsupported = await app.inject({ method: 'GET', headers,
    url: `/api/feedback/operation/stream?${new URLSearchParams(operation)}` });
  assert.equal(unsupported.statusCode, 404);
  assert.equal(unsupported.json().errorCode, 'FEEDBACK_SUBSCRIPTION_UNAVAILABLE');
  assert.deepEqual(calls, ['source_area/human/reader/scope-a', 'source_area/reader/operation-a/run-a']);
});

test('operation feedback SSE reports snapshots and an explicit read error over a real connection', async t => {
  const app = Fastify();
  t.after(() => app.close());
  installFrameworkErrorHandler(app);
  installHumanIdentityPort(app, { resolve: () => ({ id: 'reader', enabledFeatures: ['source_area'], permissions: ['observe'] }) });
  let notify: () => void = () => { assert.fail('expected exact-run subscription'); };
  let subscriptions = 0;
  let reads = 0;
  const feedback = new FeedbackEngine();
  feedback.bindOperations({
    async inspectOperation(_feature, identity, context) {
      assert.equal(context.actor.id, 'reader');
      reads++;
      if (reads === 3) throw frameworkError({
        code: 'FIXTURE_PROBE_FAILED', kind: 'io', message: '状态读取失败', source: 'test', retryable: false,
      });
      return { ...identity, status: reads === 1 ? 'running' : 'completed', title: 'Run' };
    },
    subscribeOperation(_feature, identity, _context, changed) {
      assert.deepEqual(identity, { operationId: 'operation-a', runId: 'run-a' });
      notify = changed;
      subscriptions++;
      return () => { subscriptions--; };
    },
  });
  await app.register(feedbackRoutes, { prefix: '/api/feedback', feedback });
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  const response = await fetch(`${base}/api/feedback/operation/stream?feature=source_area&operationId=operation-a&runId=run-a`,
    { signal: AbortSignal.timeout(4000) });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /^text\/event-stream/);
  const next = frames(response);
  assert.match(await next(), /"status":"running"/);
  notify();
  assert.match(await next(), /"status":"completed"/);
  notify();
  assert.match(await next(), /^event: feedback-error\ndata: .*"code":"FIXTURE_PROBE_FAILED"/);
  assert.equal(await next(), undefined);
  assert.equal(subscriptions, 0);
  notify();
  assert.equal(reads, 3);
});

test('activity feedback SSE detaches the exact authenticated observer on disconnect', async t => {
  const app = Fastify();
  t.after(() => app.close());
  installFrameworkErrorHandler(app);
  installHumanIdentityPort(app, { resolve: () => ({ id: 'reader', enabledFeatures: ['source_area'], permissions: ['observe'] }) });
  const disconnected = Promise.withResolvers<void>();
  const feedback = new FeedbackEngine();
  let notify: (() => void) | undefined;
  let reads = 0;
  feedback.activity.registerSource('fixture', {
    async listByScope(value) {
      assert.deepEqual(value, { feature: 'source_area', actor: { type: 'human', id: 'reader' }, scopeId: 'scope-a' });
      reads++;
      return [];
    },
    subscribeByScope(_scope, changed) {
      notify = changed;
      return () => disconnected.resolve();
    },
  });
  await app.register(feedbackRoutes, { prefix: '/api/feedback', feedback });
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  const controller = new AbortController();
  t.after(() => controller.abort());
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]);
  const response = await fetch(`${base}/api/feedback/activity/stream?feature=source_area&scopeId=scope-a`, { signal });
  assert.equal(response.status, 200);
  assert.equal(await frames(response)(), 'data: {"events":[]}');
  controller.abort();
  await disconnected.promise;
  notify?.();
  assert.equal(reads, 1);
});

function frames(response: Response): () => Promise<string | undefined> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  return async () => {
    for (;;) {
      const separator = buffered.indexOf('\n\n');
      if (separator !== -1) {
        const message = buffered.slice(0, separator);
        buffered = buffered.slice(separator + 2);
        return message;
      }
      const next = await reader.read();
      if (next.done) return;
      buffered += decoder.decode(next.value, { stream: true });
    }
  };
}
