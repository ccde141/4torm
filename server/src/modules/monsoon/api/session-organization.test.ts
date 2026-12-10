import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Fastify from 'fastify';
import { CollaborationRouter } from '../../../engine/collaboration/router.js';
import { installFrameworkErrorHandler } from '../../../routes/error-handler.js';
import { createMonsoonFeature } from './factory.js';
import { registerMonsoonSessions } from './sessions.js';
import type { MonsoonSession } from '../domain/session.js';

test('an opening, a tier change and a transcript save preserve each other on disk', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-01-01T00:00:00.000Z') });
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'monsoon-organization-'));
  const app = Fastify();
  t.after(async () => { await app.close(); await fs.rm(dataDir, { recursive: true, force: true }); });
  const feature = createMonsoonFeature({ dataDir });
  registerMonsoonSessions(app, new CollaborationRouter([feature.module]));
  installFrameworkErrorHandler(app);
  const list = '/sessions/agent-test';
  const base = `${list}/old`;
  const old = { id: 'old', agentId: 'agent-test', agentName: 'Fixture', title: 'Old session',
    model: '', systemPrompt: '', messages: [], createdAt: '2020-01-01T00:00:00Z', updatedAt: '2020-01-01T00:00:00Z' };
  const dir = path.join(dataDir, 'agents', old.agentId, 'sessions');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'old.json'), JSON.stringify(old));
  const original = (await app.inject(base)).json();
  assert.equal(original.tier, 'unassigned');
  assert.equal(original.organizationRevision, 0);
  assert.equal(original.lastOpenedAt, undefined);
  const open = await app.inject({ method: 'POST', url: `${base}/open` });
  assert.equal(open.statusCode, 200, open.body);
  assert.equal(open.json().previousOpenedAt, undefined);
  assert.ok(Number.isFinite(Date.parse(open.json().lastOpenedAt)));
  const [tier, save] = await Promise.all([
    app.inject({ method: 'PATCH', url: `${base}/tier`, payload: { tier: 'A' } }),
    app.inject({ method: 'PUT', url: base, payload: { expectedRevision: 0, mode: 'content',
      session: { ...original, messages: [{ id: 'message', role: 'assistant', content: 'Ready', timestamp: old.createdAt }] } } }),
  ]);
  assert.equal(tier.statusCode, 200, tier.body);
  assert.equal(save.statusCode, 200, save.body);
  assert.equal(tier.json().organizationRevision, 2);
  assert.equal(tier.json().lastOpenedAt, open.json().lastOpenedAt);
  assert.equal(tier.json().settingsUpdatedAt, '2026-01-01T00:00:00.000Z');
  const reopened = (await app.inject({ method: 'POST', url: `${base}/open` })).json();
  assert.equal(reopened.previousOpenedAt, open.json().lastOpenedAt);
  assert.equal(reopened.organizationRevision, 3);
  const stored = await createMonsoonFeature({ dataDir }).sessions.get(old.agentId, old.id);
  assert.equal(stored?.revision, 1);
  assert.equal(stored?.messageRevision, 1);
  assert.equal(stored?.messages[0]?.content, 'Ready');
  assert.equal(stored?.updatedAt, save.json().updatedAt);
  assert.equal(stored?.lastReadAt, undefined);
  assert.equal(stored?.tier, 'A');
  assert.equal(stored?.organizationRevision, 3);
  assert.equal(stored?.lastOpenedAt, reopened.lastOpenedAt);
  const summary = (await app.inject(list)).json()[0];
  assert.equal(summary.tier, 'A');
  assert.equal(summary.lastOpenedAt, reopened.lastOpenedAt);
  assert.equal(summary.organizationRevision, 3);
  assert.deepEqual(summary.messages, []);

  for (const payload of [{}, { tier: null }, { tier: 'bad' }, { tier: 'B', lastReadAt: old.createdAt }]) {
    assert.equal((await app.inject({ method: 'PATCH', url: `${base}/tier`, payload })).statusCode, 400);
  }
  assert.equal((await app.inject({ method: 'POST', url: `${base}/open`, payload: { tier: 'archived' } })).statusCode, 400);
  assert.equal((await app.inject({ method: 'POST', url: `${list}/missing/open` })).statusCode, 404);

  const grouped = [
    ['pinned-session', 'pinned'], ['archive-session', 'archived'], ['b-session', 'B'], ['b-second', 'B'],
    ['old-a', 'A'], ['c-session', 'C'], ['new', 'unassigned'],
  ] as const;
  for (const [id, level] of grouped) {
    await feature.sessions.create({ ...old, id, createdAt: '2021-01-01T00:00:00Z' });
    await feature.sessions.organize(old.agentId, id, level);
  }
  const expected = ['pinned-session', 'old', 'old-a', 'b-second', 'b-session', 'c-session', 'new', 'archive-session'];
  assert.deepEqual((await app.inject(list)).json().map((entry: { id: string }) => entry.id), expected);
  t.mock.timers.setTime(Date.parse('2026-01-02T00:00:00.000Z'));
  const repeated = (await app.inject({ method: 'PATCH', url: `${base}/tier`, payload: { tier: 'A' } })).json();
  assert.equal(repeated.organizationRevision, 3);
  assert.equal(repeated.settingsUpdatedAt, tier.json().settingsUpdatedAt);
  await app.inject({ method: 'POST', url: `${list}/old-a/open` });
  await app.inject({ method: 'POST', url: `${list}/archive-session/open` });
  assert.deepEqual((await app.inject(list)).json().map((entry: { id: string }) => entry.id), expected);
  const inactive = (await app.inject(`${list}/b-session`)).json();
  await app.inject({ method: 'PUT', url: `${list}/b-session`, payload: { mode: 'content',
    expectedRevision: inactive.revision, session: { ...inactive, messages: [
      { id: 'incoming', role: 'assistant', content: 'New reply', timestamp: new Date().toISOString() },
    ] } } });
  assert.equal((await app.inject(`${list}/b-session`)).json().lastOpenedAt, undefined);
  assert.deepEqual((await app.inject(list)).json().map((entry: { id: string }) => entry.id),
    ['pinned-session', 'old', 'old-a', 'b-session', 'b-second', 'c-session', 'new', 'archive-session']);
});

test('viewing and marking a legacy session read leave recency to saved content and edits', async t => {
  const createdAt = '2026-01-01T00:00:00.000Z';
  const discussedAt = '2026-01-02T00:00:00.000Z';
  const lastOpenedAt = '2026-01-03T00:00:00.000Z';
  const openedAt = '2026-01-04T00:00:00.000Z';
  t.mock.timers.enable({ apis: ['Date'], now: new Date(openedAt) });
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'monsoon-session-recency-'));
  const app = Fastify();
  t.after(async () => { await app.close(); await fs.rm(dataDir, { recursive: true, force: true }); });
  const feature = createMonsoonFeature({ dataDir });
  registerMonsoonSessions(app, new CollaborationRouter([feature.module]));
  installFrameworkErrorHandler(app);

  const agentId = 'agent-test';
  const list = `/sessions/${agentId}`;
  const older = `${list}/older`;
  const newer = `${list}/newer`;
  const dir = path.join(dataDir, 'agents', agentId, 'sessions');
  await fs.mkdir(dir, { recursive: true });
  const reply = { id: 'reply', role: 'assistant', content: 'Fixture reply', timestamp: createdAt } as const;
  const fixtures = [
    { id: 'priority', tier: 'pinned', updatedAt: createdAt },
    { id: 'older', tier: 'A', updatedAt: createdAt, lastOpenedAt, lastReadAt: new Date(0).toISOString(),
      messages: [reply] },
    { id: 'newer', tier: 'A', updatedAt: discussedAt },
  ];
  for (const session of fixtures) {
    await fs.writeFile(path.join(dir, `${session.id}.json`), JSON.stringify({
      agentId, agentName: 'Fixture', title: session.id, model: '', systemPrompt: '', messages: [],
      createdAt, ...session,
    }));
  }

  async function summaries() {
    const result = await app.inject(list);
    assert.equal(result.statusCode, 200, result.body);
    return result.json<MonsoonSession[]>();
  }
  async function replace(url: string, mode: 'content' | 'rename', changes: Partial<MonsoonSession>) {
    const current = (await app.inject(url)).json<MonsoonSession>();
    const result = await app.inject({ method: 'PUT', url, payload: { mode,
      expectedRevision: current.revision, session: { ...current, ...changes } } });
    assert.equal(result.statusCode, 200, result.body);
    return result.json<MonsoonSession>();
  }
  const initialOrder = ['priority', 'newer', 'older'];
  assert.deepEqual((await summaries()).map(session => session.id), initialOrder);
  const opening = await app.inject({ method: 'POST', url: `${older}/open` });
  assert.equal(opening.statusCode, 200, opening.body);
  assert.equal(opening.json().previousOpenedAt, lastOpenedAt);
  const read = await app.inject({ method: 'POST', url: `${older}/read`, payload: { lastReadAt: openedAt } });
  assert.equal(read.statusCode, 200, read.body);
  assert.deepEqual(read.json(), { lastReadAt: openedAt, unreadCount: 0 });
  const afterRead = await summaries();
  assert.deepEqual(afterRead.map(session => session.id), initialOrder);
  assert.equal(afterRead[2]?.updatedAt, createdAt);
  assert.equal(afterRead[2]?.lastOpenedAt, openedAt);

  const sameTitle = await replace(older, 'rename', { title: 'older', titleManual: true });
  assert.equal(sameTitle.updatedAt, createdAt);
  assert.deepEqual((await summaries()).map(session => session.id), initialOrder);

  const message = { id: 'human', role: 'user', content: 'A new question', timestamp: openedAt } as const;
  const sent = await replace(older, 'content', { messages: [reply, message] });
  assert.equal(sent.updatedAt, openedAt);
  assert.deepEqual((await summaries()).map(session => session.id), ['priority', 'older', 'newer']);

  const renamedAt = '2026-01-05T00:00:00.000Z';
  t.mock.timers.setTime(Date.parse(renamedAt));
  const renamed = await replace(newer, 'rename', { title: 'Edited title', titleManual: true });
  assert.equal(renamed.updatedAt, renamedAt);
  assert.deepEqual((await summaries()).map(session => session.id), initialOrder);
});
