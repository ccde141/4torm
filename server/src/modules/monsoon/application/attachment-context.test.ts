import assert from 'node:assert/strict';
import test from 'node:test';
import type { MonsoonChatMessage } from './chat-preparation.js';
import type { MonsoonMessage } from '../domain/session.js';
import type { ConversationImageRef } from '../infrastructure/attachments.js';
import { projectMonsoonAttachments } from './attachment-context.js';

function images(prefix: string, count: number): ConversationImageRef[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `${prefix}-${index}`, name: `${prefix}-${index}.png`, mimeType: 'image/png', size: 10,
  }));
}

function user(messageId: string, refs?: ConversationImageRef[]): MonsoonChatMessage {
  return { role: 'user', messageId, content: `Text for ${messageId}`, ...(refs ? { images: refs } : {}) };
}

function storedGroup(id: string, refs: ConversationImageRef[], included: number): MonsoonMessage[] {
  const timestamp = '2026-11-21T00:00:00Z';
  return [
    { id, role: 'user', content: `Text for ${id}`, timestamp, images: refs },
    { id: `${id}-answer`, role: 'assistant', content: 'Answer', timestamp,
      imageOmission: { sourceMessageId: id, included, omitted: refs.length - included } },
  ];
}

test('retains the current group, then the newest history, while preserving the order and text', () => {
  const oldest = images('oldest', 4);
  const recent = images('recent', 10);
  const current = images('current', 4);
  const source = [user('oldest', oldest), { role: 'assistant', content: 'Earlier response' },
    user('recent', recent), user('current', current)];
  const original = structuredClone(source);

  const projected = projectMonsoonAttachments(source, []);

  assert.deepEqual(projected.map(message => message.images), [oldest.slice(0, 2), undefined, recent, current]);
  assert.deepEqual(projected.map(message => message.content), source.map(message => message.content));
  assert.deepEqual(source, original);
});

test('applies a persisted omission on a follow-up without images, including a legacy source without an ID', () => {
  const refs = images('historical', 16);
  const stored = storedGroup('source', refs, 4);
  const followUp = user('follow-up');
  for (const historical of [user('source', refs), { role: 'user', content: 'Legacy input', images: refs }]) {
    const projected = projectMonsoonAttachments([historical, followUp], stored);
    assert.deepEqual(projected[0].images, refs.slice(0, 4));
    assert.equal(projected[0].content, historical.content);
    assert.equal(projected[1], followUp);
  }
  assert.deepEqual(stored[0].images, refs);
});

test('reattaching an omitted image makes it current and gives repeated IDs to the latest group', () => {
  const refs = images('historical', 8);
  const reattached = [refs[6], refs[1]];
  const projected = projectMonsoonAttachments([user('source', refs), user('current', reattached)],
    storedGroup('source', refs, 4));
  assert.deepEqual(projected.map(message => message.images), [[refs[0], refs[2], refs[3]], reattached]);
});

test('removes an omitted historical group completely without adding text', () => {
  const refs = images('historical', 4);
  const projected = projectMonsoonAttachments([user('source', refs), user('current')],
    storedGroup('source', refs, 0));
  assert.deepEqual(projected, [user('source'), user('current')]);
});
