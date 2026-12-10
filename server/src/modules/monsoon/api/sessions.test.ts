import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Fastify from 'fastify';
import { registerMonsoonSessions } from './sessions.js';
import { createMonsoonFeature } from './factory.js';
import { CollaborationRouter } from '../../../engine/collaboration/router.js';
import { AgentCollaborationGateway, configureAgentCollaborationGateway } from '../../../engine/collaboration/agent-gateway.js';
import { installFrameworkErrorHandler } from '../../../routes/error-handler.js';
import { monsoonSessionHandlers } from './session-methods.js';
import type { CollaborationContext } from '../../../engine/collaboration/contracts.js';

function session() {
  return {
    id: 'session-a', agentId: 'agent-a', agentName: 'A', title: 'New', messages: [],
    model: 'model-a', systemPrompt: '', createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z', revision: 0,
  };
}

test('the delegation source resolves the running model, the saved selection and then the bound Agent model', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-monsoon-delegation-source-'));
  const app = Fastify();
  t.after(async () => { await app.close(); await fs.rm(dataDir, { recursive: true, force: true }); });
  const feature = createMonsoonFeature({ dataDir });
  registerMonsoonSessions(app, new CollaborationRouter([feature.module]));
  configureAgentCollaborationGateway(new AgentCollaborationGateway(new CollaborationRouter(),
    async () => ({ toolMode: 'selected', tools: [] })));
  const owner = { agentId: 'agent-a', sessionId: 'session-a' };
  const registry = path.join(dataDir, 'agents');
  await fs.mkdir(registry, { recursive: true });
  await fs.writeFile(path.join(registry, 'registry.json'), JSON.stringify({ 'agent-a': { name: 'A', model: 'fixture:bound' } }));
  assert.equal((await app.inject({ method: 'POST', url: '/sessions', payload: { ...session(), model: 'fixture:saved' } })).statusCode, 201);
  assert.equal((await app.inject({ method: 'POST', url: '/sessions', payload: { ...session(), id: 'bound-session', model: '' } })).statusCode, 201);
  assert.equal(await feature.delegationSource.title(owner), 'New');
  assert.equal(await feature.delegationSource.model(owner), 'fixture:saved');
  assert.equal(await feature.delegationSource.model({ ...owner, sessionId: 'bound-session' }), 'fixture:bound');
  const runner = await feature.runtime.prepare(owner.sessionId, {
    ...owner, dataDir, model: 'fixture:current', toolMode: 'selected', toolNames: [], skillIds: [],
    temperature: 0.5, workspace: dataDir, native: true, sandboxLevel: 'none',
  }, 'fixture-active-run');
  try {
    assert.equal(await feature.delegationSource.model(owner), 'fixture:current');
    assert.equal(await feature.delegationSource.model({ ...owner, agentId: 'other' }), undefined);
  } finally { feature.runtime.releasePreparation(owner.sessionId, runner, 'fixture-active-run'); }
});

test('session API creates, lists, updates and rejects stale writes', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-session-api-'));
  const app = Fastify();
  installFrameworkErrorHandler(app);
  const feature = createMonsoonFeature({ dataDir });
  const journal = feature.journal;
  registerMonsoonSessions(app, new CollaborationRouter([feature.module]));
  t.after(async () => { await app.close(); await fs.rm(dataDir, { recursive: true, force: true }); });

  const created = await app.inject({ method: 'POST', url: '/sessions', payload: session() });
  assert.equal(created.statusCode, 201);
  assert.equal(created.json().revision, 1);
  const listed = await app.inject('/sessions/agent-a');
  assert.equal(listed.json()[0].messages.length, 0);

  const saved = await app.inject({ method: 'PUT', url: '/sessions/agent-a/session-a', payload: {
    expectedRevision: 1, mode: 'content', session: { ...created.json(), messages: [{
      id: 'message-a', role: 'user', content: 'hello', timestamp: '2026-01-01T00:00:01.000Z',
    }] },
  } });
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.json().revision, 2);
  assert.ok(saved.json().currentInput.tokens > 0);
  assert.equal(saved.json().currentInput.contextRevision, 2);
  const withEstimate = (await app.inject('/sessions/agent-a')).json()[0];
  assert.equal(withEstimate.currentInput.tokens, saved.json().currentInput.tokens);
  assert.deepEqual(withEstimate.messages, []);
  const preview = await app.inject({ method: 'POST', url: '/sessions/agent-a/session-a/input-preview',
    payload: { model: 'different:model' } });
  assert.equal(preview.statusCode, 200);
  assert.equal(preview.json().model, 'different:model');
  assert.equal((await feature.sessions.get('agent-a', 'session-a'))?.model, 'model-a');
  assert.equal((await feature.sessions.get('agent-a', 'session-a'))?.modelUsage, undefined);

  const stale = await app.inject({ method: 'PUT', url: '/sessions/agent-a/session-a', payload: {
    expectedRevision: 1, mode: 'content', session: saved.json(),
  } });
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.json().current.revision, 2);

  const writer = await journal.begin('agent-a', 'session-a', 'run-a', saved.json().messageRevision);
  await writer.append({ type: 'token', content: 'recoverable' });
  const recoverable = await app.inject('/sessions/agent-a/session-a');
  assert.equal(recoverable.json().pendingRuns[0].events[0].content, 'recoverable');
  const unrelated = await app.inject({ method: 'PUT', url: '/sessions/agent-a/session-a', payload: {
    expectedRevision: 2, mode: 'content', session: saved.json(),
  } });
  assert.equal(unrelated.statusCode, 200);
  assert.equal((await app.inject('/sessions/agent-a/session-a')).json().pendingRuns[0].runId, 'run-a');
  const absorbed = await app.inject({ method: 'PUT', url: '/sessions/agent-a/session-a', payload: {
    expectedRevision: 3, mode: 'content', session: { ...unrelated.json(), messages: [
      ...unrelated.json().messages, { id: 'run-a', role: 'assistant', content: 'recoverable',
        timestamp: '2026-01-01T00:00:02.000Z', runCommitted: true },
    ] },
  } });
  assert.equal(absorbed.statusCode, 200);
  assert.deepEqual((await app.inject('/sessions/agent-a/session-a')).json().pendingRuns, []);
});

test('session API deletion is idempotent at the HTTP boundary', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-session-api-'));
  const app = Fastify();
  installFrameworkErrorHandler(app);
  const feature = createMonsoonFeature({ dataDir });
  registerMonsoonSessions(app, new CollaborationRouter([feature.module]));
  t.after(async () => { await app.close(); await fs.rm(dataDir, { recursive: true, force: true }); });
  await app.inject({ method: 'POST', url: '/sessions', payload: session() });

  assert.equal((await app.inject({ method: 'DELETE', url: '/sessions/agent-a/session-a' })).statusCode, 200);
  assert.equal((await app.inject({ method: 'DELETE', url: '/sessions/agent-a/session-a' })).statusCode, 200);
  assert.equal((await app.inject('/sessions/agent-a/session-a')).statusCode, 404);
});

test('collaboration mode persists independently of messages, revisions and cached input estimates', async t => {
  const settingsUpdatedAt = '2026-04-02T00:00:00.000Z';
  t.mock.timers.enable({ apis: ['Date'], now: new Date(settingsUpdatedAt) });
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-session-collaboration-'));
  const app = Fastify();
  installFrameworkErrorHandler(app);
  const feature = createMonsoonFeature({ dataDir });
  registerMonsoonSessions(app, new CollaborationRouter([feature.module]));
  t.after(async () => { await app.close(); await fs.rm(dataDir, { recursive: true, force: true }); });
  const url = '/sessions/agent-a/session-a';
  const created = await app.inject({ method: 'POST', url: '/sessions', payload: {
    ...session(), messages: [{ id: 'message-a', role: 'user', content: 'hello', timestamp: session().createdAt }],
  } });
  assert.equal(created.statusCode, 201);
  const original = created.json();
  assert.equal(original.collaborationMode, undefined);
  const firstList = (await app.inject('/sessions/agent-a')).json()[0];
  assert.equal(firstList.collaborationMode, undefined);
  assert.ok(firstList.currentInput.tokens > 0);
  for (const payload of [{}, { collaborationMode: 'team' }, { collaborationMode: null },
    { collaborationMode: 'single', messages: [] }]) {
    assert.equal((await app.inject({ method: 'PATCH', url: `${url}/collaboration`, payload })).statusCode, 400);
  }
  assert.equal((await app.inject({ method: 'PATCH', url: '/sessions/agent-b/session-a/collaboration',
    payload: { collaborationMode: 'subagents' } })).statusCode, 404);
  const update = await app.inject({ method: 'PATCH', url: `${url}/collaboration`,
    payload: { collaborationMode: 'subagents' } });
  assert.equal(update.statusCode, 200);
  assert.deepEqual(update.json(), { id: 'session-a', agentId: 'agent-a', revision: original.revision,
    collaborationMode: 'subagents', collaborationRevision: 1, settingsUpdatedAt });
  const listed = (await app.inject('/sessions/agent-a')).json()[0];
  assert.equal(listed.collaborationMode, 'subagents');
  assert.equal(listed.collaborationRevision, 1);
  assert.equal(listed.settingsUpdatedAt, settingsUpdatedAt);
  assert.equal(listed.currentInput, undefined);
  const detail = (await app.inject(url)).json();
  for (const key of ['revision', 'messageRevision', 'historyRevision', 'updatedAt', 'messages'] as const) {
    assert.deepEqual(detail[key], original[key]);
  }
  assert.equal(detail.collaborationMode, 'subagents');
  assert.equal(detail.collaborationRevision, 1);
  const content = await app.inject({ method: 'PUT', url, payload: {
    expectedRevision: original.revision, mode: 'content', session: { ...original, collaborationMode: 'single', collaborationRevision: 0,
      messages: [...original.messages, { id: 'message-b', role: 'assistant', content: 'saved answer', timestamp: session().createdAt }] },
  } });
  assert.equal(content.statusCode, 200);
  assert.equal(content.json().collaborationMode, 'subagents');
  assert.equal(content.json().collaborationRevision, 1);
  assert.equal(content.json().settingsUpdatedAt, settingsUpdatedAt);
  assert.equal(content.json().messages.length, 2);
  const restarted = createMonsoonFeature({ dataDir });
  assert.equal((await restarted.sessions.get('agent-a', 'session-a'))?.collaborationMode, 'subagents');
  const changedAgainAt = '2026-04-03T00:00:00.000Z';
  t.mock.timers.setTime(Date.parse(changedAgainAt));
  const duplicate = await app.inject({ method: 'PATCH', url: `${url}/collaboration`,
    payload: { collaborationMode: 'subagents' } });
  assert.equal(duplicate.statusCode, 200);
  assert.equal(duplicate.json().collaborationRevision, 1);
  assert.equal(duplicate.json().settingsUpdatedAt, settingsUpdatedAt);
  const backToSingle = await app.inject({ method: 'PATCH', url: `${url}/collaboration`,
    payload: { collaborationMode: 'single' } });
  assert.equal(backToSingle.statusCode, 200);
  assert.deepEqual(backToSingle.json(), { id: 'session-a', agentId: 'agent-a', revision: content.json().revision,
    collaborationMode: 'single', collaborationRevision: 2, settingsUpdatedAt: changedAgainAt });

  const newSession = await app.inject({ method: 'POST', url: '/sessions', payload: {
    ...session(), id: 'session-b', collaborationMode: 'cross-area',
  } });
  assert.equal(newSession.statusCode, 201);
  assert.equal(newSession.json().collaborationMode, 'cross-area');
  assert.equal((await app.inject('/sessions/agent-a/session-b')).json().collaborationMode, 'cross-area');
});

test('deleting a journal-only reply survives reload, stale writes and subsequent content saves', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-session-delete-replay-'));
  const app = Fastify();
  installFrameworkErrorHandler(app);
  const feature = createMonsoonFeature({ dataDir });
  registerMonsoonSessions(app, new CollaborationRouter([feature.module]));
  t.after(async () => { await app.close(); await fs.rm(dataDir, { recursive: true, force: true }); });
  await app.inject({ method: 'POST', url: '/sessions', payload: session() });
  // Reproduce the real state: these runs exist only in the recovery journal.
  const failed = await feature.journal.begin('agent-a', 'session-a', 'failed-run', 1);
  await failed.append({ type: 'error', code: 'MODEL_PROVIDER_UNREACHABLE', message: 'ECONNREFUSED' });
  const done = await feature.journal.begin('agent-a', 'session-a', 'done-run', 1);
  await done.append({ type: 'answer', content: 'saved in journal only' });
  await done.append({ type: 'done' });
  const other = await feature.journal.begin('agent-a', 'session-a', 'unsaved-run', 1);
  await other.append({ type: 'token', content: 'must remain recoverable' });
  const originalLog = await fs.readFile(failed.file, 'utf8');
  const before = (await app.inject('/sessions/agent-a/session-a')).json();
  assert.equal(before.pendingRuns.length, 3);
  const payload = { expectedRevision: before.revision, mode: 'content',
    session: { ...before, deletedMessageIds: ['failed-run', 'done-run'] } };
  const removed = await app.inject({ method: 'PUT', url: '/sessions/agent-a/session-a', payload });
  assert.equal(removed.statusCode, 200);
  assert.equal(removed.json().historyRevision, before.historyRevision,
    'tombstoning journal-only replies must not invalidate compacted model history');
  assert.equal((await app.inject({ method: 'PUT', url: '/sessions/agent-a/session-a', payload })).statusCode, 409);
  // A client that does not know the new field must not drop the server's deletion intent.
  const { deletedMessageIds: _deleted, ...legacy } = removed.json();
  const saved = await app.inject({ method: 'PUT', url: '/sessions/agent-a/session-a', payload: {
    expectedRevision: legacy.revision, mode: 'content', session: { ...legacy,
      messages: [{ id: 'failed-run', role: 'assistant', content: 'stale replay', timestamp: legacy.createdAt }] },
  } });
  assert.equal(saved.statusCode, 200);
  assert.deepEqual(saved.json().messages, []);
  const restarted = createMonsoonFeature({ dataDir });
  const latest = await restarted.sessions.get('agent-a', 'session-a');
  assert.deepEqual(latest?.deletedMessageIds, ['failed-run', 'done-run']);
  assert.deepEqual((await restarted.journal.pending('agent-a', 'session-a', latest!.messages,
    true, latest!.deletedMessageIds)).map(run => run.runId), ['unsaved-run']);
  assert.equal(await restarted.journal.hasUnabsorbed('agent-a', 'session-a', latest!.messages,
    [...latest!.deletedMessageIds!, 'unsaved-run']), false);
  assert.equal(await fs.readFile(failed.file, 'utf8'), originalLog);
});

test('read metadata uses the existing session gate and cannot replace messages or model state', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-session-read-'));
  const app = Fastify();
  installFrameworkErrorHandler(app);
  const feature = createMonsoonFeature({ dataDir });
  registerMonsoonSessions(app, new CollaborationRouter([feature.module]));
  t.after(async () => { await app.close(); await fs.rm(dataDir, { recursive: true, force: true }); });
  const created = await app.inject({ method: 'POST', url: '/sessions', payload: {
    ...session(), messages: [{ id: 'run-a', role: 'assistant', content: 'stored',
      timestamp: '2026-01-01T00:00:01.000Z', runCommitted: false }],
  } });
  const lastReadAt = '2026-01-01T00:00:02.000Z';
  const payload = { expectedRevision: 1, mode: 'read', session: {
    ...created.json(), messages: [], model: 'different-model', title: 'different-title', lastReadAt,
  } };
  const read = await app.inject({ method: 'PUT', url: '/sessions/agent-a/session-a', payload });
  assert.equal(read.statusCode, 200);
  assert.deepEqual(read.json().messages, created.json().messages);
  assert.equal(read.json().model, 'model-a');
  assert.equal(read.json().title, 'New');
  assert.equal(read.json().lastReadAt, lastReadAt);
  assert.equal(read.json().revision, 1);
  assert.equal(read.json().messageRevision, 1);
  assert.equal(read.json().updatedAt, created.json().updatedAt);
  const acknowledged = await app.inject({ method: 'POST', url: '/sessions/agent-a/session-a/read',
    payload: { lastReadAt } });
  assert.equal(acknowledged.statusCode, 200);
  assert.deepEqual(acknowledged.json(), { lastReadAt, unreadCount: 0 });
  assert.deepEqual((await feature.sessions.get('agent-a', 'session-a'))?.messages, created.json().messages);
  assert.equal((await feature.sessions.get('agent-a', 'session-a'))?.revision, 1);
  assert.equal((await app.inject({ method: 'POST', url: '/sessions/agent-a/session-a/read',
    payload: { lastReadAt, messages: [] } })).statusCode, 400);
  const older = await app.inject({ method: 'PUT', url: '/sessions/agent-a/session-a', payload: {
    ...payload, session: { ...payload.session, lastReadAt: '2026-01-01T01:00:01+01:00' },
  } });
  assert.equal(older.statusCode, 200);
  assert.equal(older.json().lastReadAt, lastReadAt);
  const invalid = { ...payload, session: { ...payload.session, lastReadAt: 'invalid' } };
  assert.equal((await app.inject({ method: 'PUT', url: '/sessions/agent-a/session-a', payload: invalid })).statusCode, 400);
  assert.equal((await app.inject('/sessions/agent-a/session-a')).json().lastReadAt, lastReadAt);
  const completed = await app.inject({ method: 'PUT', url: '/sessions/agent-a/session-a', payload: {
    expectedRevision: 1, mode: 'content', session: { ...created.json(), messages: [{
      ...created.json().messages[0], content: 'completed', runCommitted: true,
    }] },
  } });
  assert.equal(completed.statusCode, 200);
  assert.equal(completed.json().lastReadAt, lastReadAt);
  assert.equal((await app.inject({ method: 'PUT', url: '/sessions/agent-a/session-a', payload })).statusCode, 409);
});

test('pending context estimates survive read-save round trips without replacing the visible transcript', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-session-preview-'));
  const app = Fastify();
  const feature = createMonsoonFeature({ dataDir });
  registerMonsoonSessions(app, new CollaborationRouter([feature.module]));
  t.after(async () => { await app.close(); await fs.rm(dataDir, { recursive: true, force: true }); });
  const messages = [{ id: 'run-a', role: 'assistant', content: 'Visible answer',
    timestamp: '2026-01-01T00:00:01.000Z', runCommitted: false,
    reasoningContent: 'Visible reasoning', toolSteps: [{ tool: 'read_file', args: { path: 'a.txt' },
      status: 'done', result: 'Original result' }] }];
  const created = (await app.inject({ method: 'POST', url: '/sessions',
    payload: { ...session(), messages } })).json();
  const writer = await feature.journal.begin('agent-a', 'session-a', 'run-a', created.messageRevision);
  await writer.append({ type: 'input-context', checkpoint: { closed: true, includedIds: [],
    context: [{ role: 'assistant', content: 'Retained context '.repeat(1000) }] } });
  const read = (await app.inject('/sessions/agent-a/session-a')).json();
  assert.deepEqual(read.messages, messages);
  assert.ok(read.currentInput.tokens > created.currentInput.tokens);
  assert.equal(read.pendingRuns[0].runId, 'run-a');
  const saved = await app.inject({ method: 'PUT', url: '/sessions/agent-a/session-a',
    payload: { expectedRevision: read.revision, mode: 'content', session: read } });
  assert.equal(saved.statusCode, 200);
  assert.deepEqual(saved.json().messages, messages);
  await app.inject('/sessions/agent-a');
  await app.inject({ method: 'POST', url: '/sessions/agent-a/session-a/input-preview', payload: {} });
  assert.deepEqual((await feature.sessions.get('agent-a', 'session-a'))?.messages, messages);
  assert.equal((await app.inject('/sessions/agent-a/session-a')).json().pendingRuns[0].runId, 'run-a');
  assert.ok((await fs.readFile(writer.file, 'utf8')).includes('input-context'));
});

test('session handlers expose only the estimate even if a preview mutates its input', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-preview-boundary-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const feature = createMonsoonFeature({ dataDir });
  const stored = await feature.sessions.create({ ...session(), messages: [{
    id: 'answer', role: 'assistant', content: 'Keep this answer', timestamp: session().createdAt,
  }] });
  const handlers = monsoonSessionHandlers({ sessions: feature.sessions, journal: feature.journal,
    preview: async value => {
      value.messages[0]!.content = '';
      value.messages = [];
      return { ...value, title: 'Temporary estimate', currentInput: { tokens: 123, images: 0,
        model: value.model, estimatedAt: value.updatedAt } };
    } });
  const context: CollaborationContext = { actor: { type: 'human', id: 'fixture', actingAs: 'human' },
    audience: 'human', enabledFeatures: new Set(['monsoon']), permissions: new Set(['observe']), requestId: 'fixture' };
  const read = await handlers.readSession.invoke(context, { agentId: 'agent-a', sessionId: 'session-a' });
  assert.deepEqual((read as typeof stored).messages, stored.messages);
  assert.equal((read as typeof stored).title, stored.title);
  assert.equal((read as { currentInput: { tokens: number } }).currentInput.tokens, 123);
  assert.deepEqual((await feature.sessions.get('agent-a', 'session-a'))?.messages, stored.messages);
  let previews = 0;
  const listing = monsoonSessionHandlers({ sessions: feature.sessions, journal: feature.journal,
    preview: async value => { previews++; return value; } });
  const summaries = await listing.listSessions.invoke(context, { agentId: 'agent-a' }) as Array<{
    messages: unknown[]; currentInput?: { tokens: number };
  }>;
  assert.equal(previews, 0, 'listing does not compile or tokenize each conversation');
  assert.deepEqual(summaries[0].messages, []);
});
