import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectCurrentMonsoonRun, inspectMonsoonRun,
  recoverMonsoonInterruption } from './run-reconciliation';
import type { ChatSession } from '../../store/chat';

const session = { id: 'session-a', agentId: 'agent-a', agentName: 'A', title: 'session-a',
  messages: [], model: 'model', systemPrompt: '', createdAt: 'now', updatedAt: 'now', revision: 7 } satisfies ChatSession;

function response(status: string, extra: Record<string, unknown> = {}) {
  return async () => new Response(JSON.stringify({
    operationId: 'session-a', runId: 'run-a', title: 'session-a', status, ...extra,
  }), { status: 200, headers: { 'content-type': 'application/json' } });
}

test('reports the persisted terminal state without resending the turn', async () => {
  let calls = 0;
  const request = async (url: string | URL | Request, init?: RequestInit) => {
    calls++;
    if (url === '/api/collaboration/invoke') return response('completed')(url, init);
    assert.equal(url, '/api/conversation/sessions/agent-a/session-a');
    assert.equal(init?.method ?? 'GET', 'GET');
    return new Response('', { status: 404 });
  };
  const result = await recoverMonsoonInterruption(session, 'run-a', 'socket closed', request);
  assert.deepEqual(result, { detail: '执行已完成，但回复未完整送达' });
  assert.equal(calls, 2);
});

test('preserves public failure details and distinguishes an active run', async () => {
  assert.equal((await recoverMonsoonInterruption(session, 'run-a', 'closed',
    response('failed', { errorMessage: '模型请求失败' }))).detail, '执行失败：模型请求失败');
  assert.equal((await recoverMonsoonInterruption(session, 'run-a', 'closed',
    response('running'))).detail, '后端仍报告执行中');
  assert.deepEqual(await recoverMonsoonInterruption(session, 'run-a', 'closed', response('aborted')),
    { detail: '执行已中止', stopped: true });
});

test('falls back to the transport error when reconciliation is unavailable', async () => {
  const request = async () => new Response('{}', { status: 404 });
  assert.deepEqual(await recoverMonsoonInterruption(session, 'run-a', 'Failed to fetch', request),
    { detail: 'Failed to fetch' });
});

test('same-run recovery rejects older revisions, deletions and incomplete or unrelated journal entries', async () => {
  const answer = { type: 'answer', content: 'should not appear' };
  const run = { runId: 'run-a', truncated: false, events: [answer, { type: 'done', status: 'completed' }] };
  for (const wire of [
    { ...session, revision: 6, pendingRuns: [run] },
    { ...session, deletedMessageIds: ['run-a'], pendingRuns: [run] },
    { ...session, pendingRuns: [{ ...run, truncated: true }] },
    { ...session, pendingRuns: [{ ...run, runId: 'other-run' }] },
    { ...session, pendingRuns: [{ ...run, events: [{ type: 'token', content: 'part' }] }] },
  ]) {
    const request: typeof fetch = async url => url === '/api/collaboration/invoke'
      ? response('completed')() : Response.json(wire);
    assert.equal((await recoverMonsoonInterruption(session, 'run-a', 'socket closed', request)).snapshot, undefined);
  }
});

test('ask state inspection distinguishes waiting, terminal and missing runs', async () => {
  assert.equal((await inspectMonsoonRun('session-a', 'run-a', response('waiting')))?.status,
    'waiting');
  assert.equal((await inspectMonsoonRun('session-a', 'run-a', response('crashed')))?.status,
    'crashed');
  assert.equal(await inspectMonsoonRun('session-a', 'run-a', async () =>
    new Response('{}', { status: 404 })), null);
});

test('current ask inspection uses the live session run instead of archived run lookup', async () => {
  const request = async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    assert.equal(body.method, 'getCurrentRun');
    assert.deepEqual(body.input, { sessionId: 'session-a' });
    return response('waiting')();
  };
  assert.equal((await inspectCurrentMonsoonRun('session-a', request))?.runId, 'run-a');
});
