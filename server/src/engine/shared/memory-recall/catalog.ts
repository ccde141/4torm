import fs from 'node:fs/promises';
import path from 'node:path';
import { listMemory, readMemorySnapshot, memoryTier } from '../agent-memory.js';
import { agentMemoryDir } from '../../../services/data-paths.js';
import { recallHash } from './storage.js';
import type { RecallDocument, RecallRecord, RecallSources, WorkRecallSource } from './contracts.js';

const workSources = new Map<string, WorkRecallSource>();

/** Binds the owner port for framework tools serving this data directory. */
export function bindWorkRecallSource(dataDir: string, source: WorkRecallSource): () => void {
  const key = path.resolve(dataDir);
  workSources.set(key, source);
  return () => { if (workSources.get(key) === source) workSources.delete(key); };
}

async function version(dataDir: string, agentId: string, slug: string) {
  if (!/^[\p{L}\p{N}_-]+$/u.test(slug)) throw new Error('RECALL_SOURCE_INVALID');
  try {
    const stat = await fs.stat(path.join(agentMemoryDir(dataDir, agentId), `${slug}.md`));
    return { revision: recallHash(`${stat.mtimeMs}:${stat.size}`), timestamp: stat.mtime.toISOString() };
  } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
}
/** Candidate scans read indexes and versions. Full text is opened only for selected sources. */
export function createRecallCatalog(dataDir: string, work = workSources.get(path.resolve(dataDir))): RecallSources {
  return { sync: (agentId, signal) => work?.sync(agentId, signal) ?? Promise.resolve(),
    readOriginal: work?.readOriginal, sessionVersion: work?.sessionVersion, list: async (agentId, kind) => {
    if (kind === 'work') return work?.list(agentId) ?? [];
    const memories = await listMemory(dataDir, agentId);
    const entries: RecallRecord[] = [];
    let cursor = 0;
    await Promise.all(Array.from({ length: Math.min(16, memories.length) }, async () => {
      while (cursor < memories.length) {
        const row = memories[cursor++], current = await version(dataDir, agentId, row.slug);
        if (current) entries.push({ id: `memory:${row.slug}`, kind: 'memory', agentId, title: row.summary.slice(0, 200),
          summary: `${row.tags.join(' ')} ${row.summary}`.slice(0, 600), category: row.category,
          archived: memoryTier(row) === 'archived', ...current });
      }
    }));
    return kind === 'memory' || !work ? entries : [...entries, ...await work.list(agentId)];
  }, read: async (agentId, id): Promise<RecallDocument | null> => {
    if (id.startsWith('work:')) return await work?.read(agentId, id) ?? null;
    if (!id.startsWith('memory:')) return null;
    const snapshot = await readMemorySnapshot(dataDir, agentId, id.slice(7));
    if (!snapshot) return null;
    const { entry, mtime, mtimeMs, size } = snapshot;
    return { id, kind: 'memory', agentId, title: entry.summary.slice(0, 200), summary: entry.summary.slice(0, 600),
      revision: recallHash(`${mtimeMs}:${size}`), timestamp: mtime.toISOString(), scope: entry.scope,
      category: entry.category, archived: memoryTier(entry) === 'archived', updated: entry.updated,
      slug: entry.slug, sessionId: entry.originSession, content: entry.detail };
  } };
}
