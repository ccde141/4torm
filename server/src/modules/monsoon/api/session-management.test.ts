import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Fastify from 'fastify';
import { CollaborationRouter } from '../../../engine/collaboration/router.js';
import { TeamStore } from '../../../engine/conversation/team/store.js';
import { collaborationRoutes } from '../../../routes/collaboration.js';
import { installHumanIdentityPort } from '../../../routes/collaboration-context.js';
import { installFrameworkErrorHandler } from '../../../routes/error-handler.js';
import { FileMonsoonRunRepository } from '../infrastructure/run-repository.js';
import { createMonsoonFeature } from './factory.js';
import { monsoonRoutes } from './routes.js';
import type { MonsoonMessage } from '../domain/session.js';

test('mounted session and collaboration routes preserve branch history, isolate probes and gate management commands', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'monsoon-management-http-'));
  const app = Fastify();
  t.after(async () => { await app.close(); await fs.rm(dataDir, { recursive: true, force: true }); });
  app.decorate('dataDir', dataDir);
  installFrameworkErrorHandler(app);
  installHumanIdentityPort(app, { resolve: request => ({ id: 'tester', enabledFeatures: ['monsoon'],
    permissions: request.headers['x-test-role'] === 'reader' ? ['observe']
      : request.headers['x-test-role'] === 'admin' ? ['observe', 'design', 'administer'] : ['observe', 'design'] }) });
  const agentId = 'agent-tester', sourceId = 'agent-tester-source', siblingId = 'agent-tester-sibling';
  const targetId = 'agent-tester-branch', at = '2025-12-03T00:09:00Z';
  const feature = createMonsoonFeature({ dataDir, branchDelegations: async owner =>
    owner.agentId === agentId && owner.sessionId === sourceId ? [{ id: 'old-dispatch', feature: 'cyclone',
      objective: 'Synthetic delivery', status: 'completed', createdAt: at, updatedAt: at, revision: 1,
      reports: [], activity: [], events: [], commands: [], handoffs: [], toolResults: [] }] : [] });
  const router = new CollaborationRouter([feature.module]);
  await app.register(monsoonRoutes, { prefix: '/api/conversation', feature, router });
  await app.register(collaborationRoutes, { prefix: '/api/collaboration', router });
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  async function request(method: string, url: string, payload?: unknown, status = 200, role = 'editor') {
    const response = await fetch(address + url, { method, headers: {
      'x-test-role': role, ...(payload === undefined ? {} : { 'content-type': 'application/json' }) },
      body: payload === undefined ? undefined : JSON.stringify(payload) });
    const body = await response.text();
    assert.equal(response.status, status, `${method} ${url} → ${body.slice(0, 500)}`);
    return JSON.parse(body);
  }
  const base = '/api/conversation/sessions';
  const list = `${base}/${agentId}`, source = `${list}/${sourceId}`, branch = `${list}/${targetId}`;
  const session = { id: sourceId, agentId, agentName: 'Synthetic', model: '', systemPrompt: '',
    title: 'Original topic', createdAt: at, updatedAt: at, messages: [
      { id: 'message-source', role: 'user', content: 'Original text', timestamp: at },
      { id: 'compact-source', role: 'system', type: 'compact-marker', content: 'Original summary', timestamp: at },
    ] };
  await fs.mkdir(path.join(dataDir, 'agents'));
  await fs.writeFile(path.join(dataDir, 'agents', 'registry.json'),
    JSON.stringify({ [agentId]: { id: agentId, name: 'Synthetic' } }));
  const invoke = (method: string, input: unknown) => request('POST', '/api/collaboration/invoke', { feature: 'monsoon', method, input });
  const trace = (operationId: string) => request('POST', '/api/collaboration/records/find', { feature: 'monsoon', operationId });

  await request('POST', base, session, 201);
  await request('POST', base, { ...session, id: siblingId, messages: [] }, 201);
  await request('PATCH', source + '/tier', { tier: 'A' });
  await request('PATCH', list + '/' + siblingId + '/tier', { tier: 'A' });
  const orderBeforeOpening = (await request('GET', list)).map((s: { id: string }) => s.id);
  for (const id of [siblingId, sourceId]) await request('POST', list + '/' + id + '/open');
  assert.deepEqual((await request('GET', list)).map((s: { id: string }) => s.id), orderBeforeOpening);
  await request('PATCH', source + '/tier', { tier: 'archived' }, 403, 'reader');
  await request('POST', source + '/branch', { targetId }, 403, 'reader');
  await request('DELETE', source, undefined, 403);
  const team = new TeamStore(dataDir, { agentId, sessionId: sourceId });
  const permits = { tools: [], skills: [], sandboxLevel: 'project' as const };
  const member = await team.create({ name: 'Fixture child', mission: 'Check', rolePrompt: '',
    taskContext: '', constraints: '', permissions: permits }, permits);
  const dispatch = await team.start(member.id, 'Check', permits);
  await team.checkpoint(member.id, dispatch.id, [{ role: 'assistant', content: 'Child reply' }]);
  await team.finish(member.id, dispatch.id, 'completed', 'Child report');
  await new FileMonsoonRunRepository(dataDir).save({ schemaVersion: 1, sessionId: sourceId, agentId,
    runId: 'source-trace', phase: 'completed', status: 'completed', updatedAt: at });
  assert.equal((await trace(sourceId)).items.length, 1);

  const copy = await request('POST', source + '/branch', { targetId }, 201);
  assert.equal(copy.id, targetId);
  assert.equal(copy.tier, 'A');
  assert.equal(copy.branchedFromSessionId, sourceId);
  assert.equal(copy.lastOpenedAt, undefined);
  assert.equal(copy.settingsUpdatedAt, undefined);
  assert.deepEqual(copy.messages.map((m: { content: string }) => m.content), session.messages.map(m => m.content));
  assert.ok(copy.messages.every((m: { id: string }) => !session.messages.some(old => old.id === m.id)));
  assert.equal((await request('POST', source + '/branch', { targetId }, 201)).id, copy.id);
  assert.equal((await request('GET', list)).length, 3);
  assert.equal((await request('POST', branch + '/open')).previousOpenedAt, undefined);
  assert.deepEqual((await trace(targetId)).items, []);
  assert.deepEqual((await invoke('listWorkRecords', { agentId })).items.map((s: { sessionId: string }) => s.sessionId), [sourceId]);
  const renamed = await request('PUT', branch, { expectedRevision: copy.revision, mode: 'rename', session: { ...copy, title: 'Independent branch' } });
  assert.equal((await request('GET', source)).title, 'Original topic');
  const legacy = renamed.messages.map(({ branchHistory: _inherited, ...message }: MonsoonMessage) => message);
  const saved = await request('PUT', branch, { expectedRevision: renamed.revision, mode: 'content',
    session: { ...renamed, messages: [...legacy,
      { id: 'new-compact', role: 'system', type: 'compact-marker', content: 'Real branch work', timestamp: at, branchHistory: true }] } });
  assert.equal(saved.messages[1].branchHistory, true);
  assert.equal(saved.messages.at(-1).branchHistory, undefined);
  const work = (await invoke('listWorkRecords', { agentId })).items.filter((row: { sessionId: string }) => row.sessionId === targetId);
  assert.equal(work.length, 1);
  assert.match(work[0].summary, /Real branch work/);
  const copyTeam = await invoke('getTeam', { agentId, sessionId: targetId });
  assert.equal(copyTeam.members[0].name, 'Fixture child');
  assert.notEqual(copyTeam.members[0].id, member.id);
  assert.equal(copyTeam.reports[0].content, 'Child report');
  assert.equal((await request('GET', branch)).inheritedDelegations[0].objective, 'Synthetic delivery');
  await request('DELETE', source, undefined, 200, 'admin');
  await request('GET', source, undefined, 404);
  assert.equal((await request('GET', branch)).title, 'Independent branch');
  assert.equal((await request('GET', branch)).inheritedDelegations[0].objective, 'Synthetic delivery');
  assert.equal((await request('GET', `/api/conversation/team/context?agentId=${agentId}&sessionId=${targetId}&memberId=${copyTeam.members[0].id}`)).messages[0].content, 'Child reply');
  assert.deepEqual((await trace(targetId)).items, []);
  await request('DELETE', branch, undefined, 200, 'admin');
  assert.deepEqual((await request('GET', list)).map((s: { id: string }) => s.id), [siblingId]);
});
