import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ContextMessage } from '../../shared/types.js';
import { atomicWriteFile } from '../../shared/atomic-io.js';
import { teamError, type TeamOwner, type TeamState } from './types.js';
import { parseState, validateContext, validateOwner } from './validation.js';

// One server owns a data directory. Serialize the entire transaction across store instances.
const transactions = new Map<string, Promise<unknown>>();

function stateFile(dataDir: string, owner: TeamOwner): string {
  validateOwner(owner);
  return path.resolve(dataDir, 'agents', owner.agentId, 'sessions', `${owner.sessionId}.team`, 'state.json');
}
async function guard(dataDir: string, file: string): Promise<void> {
  let current = path.resolve(dataDir);
  const parts = path.relative(current, file).split(path.sep);
  for (const [index, part] of parts.entries()) {
    current = path.join(current, part);
    let stat;
    try { stat = await fs.lstat(current); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    if (stat.isSymbolicLink() || (index < parts.length - 1 && !stat.isDirectory())) throw teamError('TEAM_PATH_UNSAFE');
  }
}
async function readFile(dataDir: string, owner: TeamOwner, file: string): Promise<TeamState> {
  await guard(dataDir, file);
  let raw;
  try { raw = await fs.readFile(file, 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { version: 1, revision: 0, ...owner, members: [], reports: [] };
    }
    throw error;
  }
  return parseState(raw, owner);
}
export async function readTeam(dataDir: string, owner: TeamOwner): Promise<TeamState> {
  return readFile(dataDir, owner, stateFile(dataDir, owner));
}

/** Export durable member records to an unpublished branch; this never contacts the team runner. */
export async function stageTeamBranch(dataDir: string, owner: TeamOwner, newOwner: TeamOwner, directory: string,
  ids: { collect(value: unknown): void; rewrite<T>(value: T): T }): Promise<void> {
  const file = stateFile(dataDir, owner);
  const state = await readFile(dataDir, owner, file);
  if (!state.revision && !state.members.length && !state.reports.length && !state.messages?.length) return;
  ids.collect(state);
  const copy = { ...ids.rewrite(state), ...newOwner };
  for (const member of copy.members) {
    if (member.run?.status === 'running') member.run.status = 'snapshot';
  }
  for (const report of copy.reports) report.branchHistory = true;
  for (const message of copy.messages ?? []) message.branchHistory = true;
  const raw = JSON.stringify(copy);
  parseState(raw, newOwner);
  await fs.mkdir(directory);
  await fs.writeFile(path.join(directory, 'state.json'), raw, { flag: 'wx' });
  const archives = path.join(path.dirname(file), 'compactions');
  await guard(dataDir, archives);
  let names;
  try { names = await fs.readdir(archives, { withFileTypes: true }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  for (const item of names) {
    if (!item.name.endsWith('.json')) continue;
    if (!item.isFile()) throw teamError('TEAM_PATH_UNSAFE');
    const archive = JSON.parse(await fs.readFile(path.join(archives, item.name), 'utf8'));
    if (!state.members.some(member => member.id === archive.memberId)) throw teamError('TEAM_CORRUPT');
    validateContext(archive.context);
    ids.collect(archive);
    await fs.mkdir(path.join(directory, 'compactions'), { recursive: true });
    await fs.writeFile(path.join(directory, 'compactions', randomUUID() + '.json'), JSON.stringify(ids.rewrite(archive)));
  }
}

export async function archiveTeamContext(dataDir: string, owner: TeamOwner,
  memberId: string, context: ContextMessage[]): Promise<void> {
  const state = await readTeam(dataDir, owner);
  if (!state.members.some(member => member.id === memberId)) throw teamError('TEAM_MEMBER_NOT_FOUND');
  const file = path.join(path.dirname(stateFile(dataDir, owner)), 'compactions', `${randomUUID()}.json`);
  await guard(dataDir, file);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await guard(dataDir, file);
  await atomicWriteFile(file, JSON.stringify({ memberId, context }));
}
export async function mutateTeam<T>(dataDir: string, owner: TeamOwner, update: (state: TeamState) => T): Promise<T> {
  const file = stateFile(dataDir, owner);
  const prior = transactions.get(file);
  const next = Promise.resolve(prior).catch(() => undefined).then(async () => {
    const state = await readFile(dataDir, owner, file);
    const before = JSON.stringify(state);
    const result = update(state);
    if (JSON.stringify(state) !== before) {
      state.revision++;
      const serialized = JSON.stringify(state);
      parseState(serialized, owner);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await guard(dataDir, file);
      await atomicWriteFile(file, serialized);
    }
    return structuredClone(result);
  });
  transactions.set(file, next);
  try { return await next; }
  finally { if (transactions.get(file) === next) transactions.delete(file); }
}
