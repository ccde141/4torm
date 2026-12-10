import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import type { MonsoonMessage, MonsoonSession } from '../domain/session.js';
import { activeMonsoonMessages } from '../application/active-context.js';
import { verifyLatestManualCompaction } from './verified-compaction.js';

const timestamp = '2026-11-22T01:00:00.000Z';
const archivedAt = '2026-11-22T01:01:00.000Z';
const markerAt = '2026-11-22T01:02:00.000Z';
const sourceMessage: MonsoonMessage = { id: 'source', role: 'user', content: 'Fixture source', timestamp };
const tail = { role: 'user', content: 'Retained recent wording' };

async function fixture(t: TestContext, additions: unknown[] = []) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-verify-marker-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const old: MonsoonSession = { id: 's', agentId: 'a', agentName: 'Fixture', title: 'Fixture',
    model: 'fixture:model', systemPrompt: 'Rules', createdAt: timestamp, updatedAt: timestamp,
    messages: [sourceMessage], incarnation: 'fixture-session', revision: 12,
    messageRevision: 10, historyRevision: 6 };
  const marker: MonsoonMessage = { id: 'marker', role: 'system', content: 'Concise summary', timestamp: markerAt,
    type: 'compact-marker', contextExact: true, nativeContext: [
      { role: 'system', content: '[历史压缩记录]\nConcise summary' }, tail,
    ], committedRevision: 13, historyRevision: 6 };
  const session: MonsoonSession = { ...old, messages: [sourceMessage, marker,
    { id: 'later', role: 'user', content: 'Edited suffix', timestamp: markerAt }],
    revision: 14, messageRevision: 12, historyRevision: 7, deletedMessageIds: ['journal-only-run'] };
  const directory = path.join(dataDir, 'agents', 'a', 'sessions', 's.compactions');
  await fs.mkdir(directory, { recursive: true });
  const archive = () => fs.writeFile(path.join(directory, `${Date.parse(archivedAt)}-${randomUUID()}.json`),
    JSON.stringify({ version: 1, reason: 'manual', archivedAt, session: old,
      context: [{ role: 'user', content: sourceMessage.content }, ...additions, tail] }));
  await archive();
  return { dataDir, session, marker, archive };
}

test('restores an unchanged manual marker in memory when a new tombstone names only an unrelated run', async t => {
  const { dataDir, session, marker } = await fixture(t);
  const original = structuredClone(session);
  assert.deepEqual(activeMonsoonMessages(session).map(message => message.id), ['source', 'later']);
  const verified = await verifyLatestManualCompaction(dataDir, session);
  assert.equal(verified.messages[1].historyRevision, 7);
  assert.equal(verified.messages[1].nativeContext, marker.nativeContext);
  assert.deepEqual(activeMonsoonMessages(verified).map(message => message.id), ['marker', 'later']);
  assert.deepEqual(session, original);
});

test('leaves a marker stale if a covered raw message was edited or deleted', async t => {
  const { dataDir, session } = await fixture(t);
  const changed = { ...session, messages: [{ ...sourceMessage, content: 'Changed' }, ...session.messages.slice(1)] };
  assert.equal(await verifyLatestManualCompaction(dataDir, changed), changed);
  const deleted = { ...session, messages: session.messages.slice(1), deletedMessageIds: [sourceMessage.id] };
  assert.equal(await verifyLatestManualCompaction(dataDir, deleted), deleted);
});

test('leaves a marker stale if a tombstone matches a human input present only in archived context', async t => {
  const { dataDir, session } = await fixture(t, [{ role: 'user', content: 'Removed nested input', humanInputId: 'nested' }]);
  const deleted = { ...session, deletedMessageIds: ['nested'] };
  assert.equal(await verifyLatestManualCompaction(dataDir, deleted), deleted);
});

test('declines ambiguous archives and refuses to repair automatic markers or unproven retained data', async t => {
  const { dataDir, session, marker, archive } = await fixture(t);
  const automatic = { ...session, messages: [sourceMessage, { ...marker, execution: { assistantId: 'a' } }] };
  assert.equal(await verifyLatestManualCompaction(dataDir, automatic), automatic);
  const parts = marker.nativeContext as unknown[];
  const changed = { ...session, messages: [sourceMessage, { ...marker, nativeContext: [parts[0],
    { ...tail, content: 'Fixture not in original context' },
  ] }] };
  assert.equal(await verifyLatestManualCompaction(dataDir, changed), changed);
  await archive();
  assert.equal(await verifyLatestManualCompaction(dataDir, session), session);
});
