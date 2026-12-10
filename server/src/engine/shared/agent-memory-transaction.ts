import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteFile } from './atomic-io.js';
import { frameworkError } from './framework-error.js';

interface MemoryUndo {
  version: 1;
  slug: string;
  entry: string | null;
  index: string | null;
}

const journalName = '.memory-undo.json';

async function readOptional(file: string): Promise<string | null> {
  try { return await fs.readFile(file, 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function replace(file: string, value: string | null): Promise<void> {
  if (value === null) await fs.rm(file, { force: true });
  else await atomicWriteFile(file, value);
}

/** Called while holding the Agent's memory lock, before serving a read or starting another write. */
export async function recoverMemoryWrite(directory: string): Promise<void> {
  const journal = path.join(directory, journalName);
  const raw = await readOptional(journal);
  if (raw === null) return;
  try {
    const undo: Partial<MemoryUndo> | null = JSON.parse(raw);
    if (undo?.version !== 1 || typeof undo.slug !== 'string' || undo.slug.toLowerCase() === 'index'
      || !/^[\p{L}\p{N}_-]+$/u.test(undo.slug)
      || (undo.entry !== null && typeof undo.entry !== 'string')
      || (undo.index !== null && typeof undo.index !== 'string')) {
      throw new Error('INVALID_MEMORY_UNDO');
    }
    const entry = path.join(directory, `${undo.slug}.md`);
    const index = path.join(directory, 'index.md');
    if (await readOptional(entry) !== undo.entry) await replace(entry, undo.entry);
    if (await readOptional(index) !== undo.index) await replace(index, undo.index);
    await fs.rm(journal);
  } catch (cause) {
    throw frameworkError({ code: 'AGENT_MEMORY_RECOVERY_PENDING', kind: 'io',
      message: '上一次记忆变更尚未恢复。请在存储恢复后重试。', source: 'agent.memory', retryable: true }, { cause });
  }
}

/** Removing the durable undo record commits the entry and its index together. */
export async function commitMemoryWrite(
  directory: string, slug: string, entryValue: string | null, indexValue: string,
): Promise<void> {
  const journal = path.join(directory, journalName);
  const entry = path.join(directory, `${slug}.md`);
  const index = path.join(directory, 'index.md');
  const undo: MemoryUndo = { version: 1, slug, entry: await readOptional(entry), index: await readOptional(index) };
  await atomicWriteFile(journal, JSON.stringify(undo));
  try {
    await replace(entry, entryValue);
    await replace(index, indexValue);
    await fs.rm(journal);
  } catch (error) {
    await recoverMemoryWrite(directory);
    throw error;
  }
}
