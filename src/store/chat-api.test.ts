import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSession, deleteSession, getSession, getSessionSnapshot, getSessionsByAgent,
  markSessionRead, saveSession, deleteSessionMessage, getCachedMessages,
  saveSessionCollaborationMode, type ChatSession } from './chat.js';
import type { Agent } from '../types';

const value: ChatSession = {
  id: 'session-a', agentId: 'agent-a', agentName: 'A', title: 'New', messages: [],
  model: 'model-a', systemPrompt: '', createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z', revision: 1,
};

test('a stalled final save releases the write queue without retrying or caching an unconfirmed response', async t => {
  const controller = new AbortController();
  t.mock.method(AbortSignal, 'timeout', () => controller.signal);
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async (_input, init) => {
    if (++requests > 1) return Response.json({ ...value, revision: 2 });
    assert.equal(init?.signal, controller.signal);
    return new Response(new ReadableStream({
      start(body) { controller.signal.addEventListener('abort', () => body.error(controller.signal.reason)); },
    }));
  });
  const first = saveSession(value);
  const second = saveSession(value);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(requests, 1);
  controller.abort(new DOMException('保存确认超时', 'TimeoutError'));
  await assert.rejects(first, /保存确认超时/);
  assert.equal((await second).revision, 2);
  assert.equal(requests, 2);
});

test('new empty sessions start before work and the existing default acknowledgement requires only the read endpoint', async t => {
  const serverTime = Date.parse('2026-01-01T01:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now: serverTime + 3600000 });
  const session = buildSession({ id: 'agent-a', name: 'A' } as Agent);
  assert.ok(Date.parse(session.lastReadAt!) < serverTime);
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    assert.ok(String(input).endsWith('/read'));
    return Response.json({ ...JSON.parse(String(init?.body)), unreadCount: 0 });
  });
  const receipt = await markSessionRead(session.id);
  assert.equal(Date.parse(receipt!.lastReadAt), Date.now());
});

test('deleting a recovered message saves its deletion intent together with the filtered transcript', async t => {
  const original = { ...value, deletedMessageIds: ['earlier'], messages: [
    { id: 'failed-run', role: 'assistant' as const, content: 'ECONNREFUSED', timestamp: value.createdAt },
  ] };
  t.mock.method(globalThis, 'fetch', async (_input, init) => {
    const body = JSON.parse(String(init?.body));
    assert.equal(init?.method, 'PUT');
    assert.equal(body.expectedRevision, 1);
    assert.deepEqual(body.session.messages, []);
    assert.deepEqual(body.session.deletedMessageIds, ['earlier', 'failed-run']);
    return Response.json({ ...body.session, revision: 2 });
  });
  assert.equal((await deleteSessionMessage(original, 'failed-run')).revision, 2);
  assert.equal(original.messages.length, 1);
});

test('chat store uses the Monsoon session API instead of generic storage paths', async t => {
  const calls: Array<{ path: string; method: string; body?: unknown }> = [];
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const path = String(input);
    calls.push({ path, method: init?.method ?? 'GET',
      ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    if (path === '/api/conversation/sessions/agent-a') return Response.json([value]);
    if (path === '/api/conversation/sessions/agent-a/session-a' && init?.method === 'PUT') {
      return Response.json({ ...value, revision: 2 });
    }
    if (path === '/api/conversation/sessions/agent-a/session-a' && init?.method === 'DELETE') {
      return Response.json({ ok: true });
    }
    if (path === '/api/conversation/sessions/agent-a/session-a') return Response.json(value);
    return new Response('', { status: 404 });
  });

  assert.equal((await getSessionsByAgent('agent-a')).length, 1);
  assert.equal((await getSession('session-a', 'agent-a'))?.revision, 1);
  await saveSession(value);
  await deleteSession('session-a', 'agent-a');
  assert.equal(calls.some(call => call.path.startsWith('/api/storage/')), false);
  assert.equal((calls.find(call => call.method === 'PUT')?.body as {
    expectedRevision: number;
  }).expectedRevision, 1);
});

test('chat store exposes revision conflicts without retrying', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    return Response.json({ error: '会话已被其他操作更新', current: { ...value, revision: 2 } },
      { status: 409 });
  });
  await assert.rejects(saveSession(value), /会话已被其他操作更新/);
  assert.equal(calls, 1);
});

test('saving a collaboration mode updates only session metadata and retains the cached transcript', async t => {
  const current = { ...value, id: 'session-mode', messages: [{ id: 'message-a', role: 'user' as const,
    content: 'keep this message', timestamp: value.createdAt }] };
  const metadata = { id: current.id, agentId: current.agentId, revision: 1,
    collaborationMode: 'cross-area', collaborationRevision: 2 };
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    if (!init?.method) return Response.json(current);
    assert.equal(input, '/api/conversation/sessions/agent-a/session-mode/collaboration');
    assert.equal(init.method, 'PATCH');
    assert.deepEqual(JSON.parse(String(init.body)), { collaborationMode: 'cross-area' });
    return Response.json(metadata);
  });
  await getSession(current.id, current.agentId);
  const cached = getCachedMessages(current.id);
  assert.deepEqual(await saveSessionCollaborationMode(current.agentId, current.id, 'cross-area'), metadata);
  assert.deepEqual(cached, current.messages);
  assert.deepEqual(getCachedMessages(current.id), cached);
});

test('an ask status snapshot does not regress the session write revision', async t => {
  const id = 'session-snapshot-a';
  const current = { ...value, id, revision: 2 };
  let reads = 0;
  let writtenRevision: number | undefined;
  t.mock.method(globalThis, 'fetch', async (_input, init) => {
    if (init?.method === 'PUT') {
      writtenRevision = JSON.parse(String(init.body)).expectedRevision;
      return Response.json({ ...current, revision: 3 });
    }
    reads++;
    return Response.json({ ...current, revision: reads === 1 ? 2 : 1 });
  });
  await getSession(id, 'agent-a');
  assert.equal((await getSessionSnapshot(id, 'agent-a'))?.revision, 1);
  await saveSession(current);
  assert.equal(writtenRevision, 2);
});

test('a cached newer revision cannot authorize an older message payload', async t => {
  const stale = { ...value, id: 'session-stale-payload', revision: 3,
    messages: [{ id: 'old', role: 'user' as const, content: 'old', timestamp: value.createdAt }] };
  const newer = { ...stale, revision: 4, messages: [...stale.messages,
    { id: 'external', role: 'assistant' as const, content: 'append', timestamp: value.createdAt }] };
  let body: { expectedRevision: number; session: ChatSession } | undefined;
  t.mock.method(globalThis, 'fetch', async (_input, init) => {
    if (init?.method === 'PUT') {
      body = JSON.parse(String(init.body));
      return Response.json({ error: '会话已被其他操作更新' }, { status: 409 });
    }
    return Response.json(newer);
  });

  await getSession(stale.id, stale.agentId);
  await assert.rejects(saveSession(stale), /会话已被其他操作更新/);
  assert.equal(body?.expectedRevision, 3);
  assert.deepEqual(body?.session.messages.map(message => message.id), ['old']);
});

test('marking a recovered conversation read neither fetches nor saves the transcript', async t => {
  const current = { ...value, id: 'session-read-only', messageRevision: 4,
    messages: [{ id: 'run-a', inputRunId: 'run-a', role: 'assistant' as const, content: '',
      timestamp: value.createdAt, runCommitted: false }] };
  const calls: string[] = [];
  let written: { lastReadAt: string } | undefined;
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    calls.push(`${init?.method ?? 'GET'} ${input}`);
    if (init?.method === 'POST') {
      written = JSON.parse(String(init.body));
      return Response.json({ lastReadAt: written?.lastReadAt, unreadCount: 0 });
    }
    return Response.json({ ...current, pendingRuns: [{ runId: 'run-a', truncated: false,
      events: [{ type: 'reasoning', content: 'recovered reasoning' }] }] });
  });
  await getSession(current.id, current.agentId);
  calls.length = 0;
  const clickedAt = '2026-01-01T00:00:05.000Z';
  const receipt = await markSessionRead(current.id, clickedAt);
  assert.deepEqual(calls, [`POST /api/conversation/sessions/agent-a/${current.id}/read`]);
  assert.equal(written?.lastReadAt, clickedAt);
  assert.deepEqual(receipt, { lastReadAt: clickedAt, unreadCount: 0 });
  assert.deepEqual(Object.keys(written!), ['lastReadAt']);
});
