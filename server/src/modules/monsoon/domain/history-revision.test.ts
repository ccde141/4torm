import assert from 'node:assert/strict';
import test from 'node:test';
import type { MonsoonSession } from './session.js';
import { historyRevision } from './history-revision.js';

test('deleting only an unabsorbed journal keeps the compacted history revision', () => {
  const timestamp = '2026-01-01T00:00:00.000Z';
  const saved: MonsoonSession = { id: 'session', agentId: 'agent', agentName: 'Agent', title: 'Session',
    model: 'fixture:model', systemPrompt: '', createdAt: timestamp, updatedAt: timestamp,
    revision: 16, messageRevision: 16, historyRevision: 6, messages: [
      { id: 'u', role: 'user', content: 'Original', timestamp },
      { id: 'm', role: 'system', type: 'compact-marker', content: 'Summary', timestamp,
        nativeContext: [{ role: 'user', content: 'Included input', humanInputId: 'included' }] },
    ] };
  assert.equal(historyRevision(saved, { ...saved, deletedMessageIds: ['journal-only'] }), 6);
  assert.equal(historyRevision(saved, { ...saved, deletedMessageIds: ['included'] }), 7);
  assert.equal(historyRevision(saved, { ...saved, messages: saved.messages.slice(1), deletedMessageIds: ['u'] }), 7);
});
