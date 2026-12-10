import fs from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { agentSessionsDir } from '../../../services/data-paths.js';
import { parseMonsoonSession, type MonsoonMessage, type MonsoonSession } from '../domain/session.js';

/** A legacy manual marker may still describe the same data after a history change elsewhere. */
export async function verifyLatestManualCompaction(dataDir: string, session: MonsoonSession): Promise<MonsoonSession> {
  let index = session.messages.length - 1;
  while (index >= 0 && session.messages[index].type !== 'compact-marker') index--;
  const marker = session.messages[index];
  const historyRevision = session.historyRevision ?? 0;
  if (!marker || marker.execution !== undefined || marker.contextExact !== true
    || !revision(marker.historyRevision) || marker.historyRevision >= historyRevision
    || !revision(marker.committedRevision) || marker.committedRevision < 2
    || !Array.isArray(marker.nativeContext) || !marker.nativeContext.length) return session;

  const directory = path.join(agentSessionsDir(dataDir, session.agentId), `${session.id}.compactions`);
  const markerTime = Date.parse(marker.timestamp);
  let candidates: ManualCompactionSource[];
  try {
    candidates = [];
    for (const item of await fs.readdir(directory, { withFileTypes: true })) {
      const created = /^(\d+)-[a-f0-9-]+\.json$/i.exec(item.name);
      if (!item.isFile() || !created || Number(created[1]) > markerTime) continue;
      const source = readManualSource(await fs.readFile(path.join(directory, item.name), 'utf8'), session);
      if (!source || source.time > markerTime || source.session.revision !== marker.committedRevision - 1
        || (source.session.historyRevision ?? 0) !== marker.historyRevision) continue;
      candidates.push(source);
      if (candidates.length > 1) return session;
    }
  } catch { return session; }

  const source = candidates[0];
  if (!source || !unchangedSource(source, session, marker, index)) return session;
  const messages = [...session.messages];
  messages[index] = { ...marker, historyRevision };
  return { ...session, messages };
}

interface ManualCompactionSource {
  session: MonsoonSession;
  time: number;
  context: unknown[];
}

function readManualSource(text: string, current: MonsoonSession): ManualCompactionSource | undefined {
  const archive: unknown = JSON.parse(text);
  if (!record(archive) || archive.version !== 1 || archive.reason !== 'manual'
    || typeof archive.archivedAt !== 'string' || !Array.isArray(archive.context)) return;
  const time = Date.parse(archive.archivedAt);
  if (!Number.isFinite(time)) return;
  const session = parseMonsoonSession(archive.session);
  if (session.id !== current.id || session.agentId !== current.agentId || session.incarnation !== current.incarnation
    || session.createdAt !== current.createdAt || Date.parse(session.updatedAt) > time) return;
  return { session, time, context: archive.context };
}

function unchangedSource(source: ManualCompactionSource, session: MonsoonSession, marker: MonsoonMessage,
  index: number): boolean {
  // Match the literal saved rows as well as the active context they produced. Editing a row before
  // an earlier marker must invalidate its descendant even if that row is already absent from the prompt.
  if (!isDeepStrictEqual(source.session.messages, session.messages.slice(0, index))) return false;

  const context = marker.nativeContext as unknown[];
  if (!record(context[0]) || context[0].role !== 'system'
    || context[0].content !== `[历史压缩记录]\n${marker.content}`) return false;
  if (!retainedInOrder(context.slice(1), source.context)) return false;

  const archivedDeleted = new Set(source.session.deletedMessageIds);
  const newDeleted = new Set((session.deletedMessageIds ?? []).filter(id => !archivedDeleted.has(id)));
  return newDeleted.size === 0 || !referencesDeletedSource([source.session.messages, source.context, context], newDeleted);
}

function retainedInOrder(retained: unknown[], source: unknown[]): boolean {
  let index = 0;
  for (const message of retained) {
    while (index < source.length && !isDeepStrictEqual(message, source[index])) index++;
    if (index >= source.length) return false;
    index++;
  }
  return true;
}

const SOURCE_IDENTIFIERS = new Set(['id', 'messageId', 'humanInputId', 'inputId', 'runId', 'inputRunId',
  'sourceRunId', 'assistantId', 'sourceMessageId']);
const SOURCE_IDENTIFIER_LISTS = new Set(['includedIds', 'inputIncludedIds']);

function referencesDeletedSource(value: unknown, deleted: ReadonlySet<string>): boolean {
  if (Array.isArray(value)) return value.some(item => referencesDeletedSource(item, deleted));
  if (!record(value)) return false;
  return Object.entries(value).some(([key, item]) => {
    if (SOURCE_IDENTIFIERS.has(key) && typeof item === 'string') return deleted.has(item);
    if (SOURCE_IDENTIFIER_LISTS.has(key) && Array.isArray(item)) return item.some(id => deleted.has(id));
    return referencesDeletedSource(item, deleted);
  });
}

function revision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
