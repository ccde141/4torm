import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { atomicWriteFile } from '../../../engine/shared/atomic-io.js';
import { readTaskboard } from '../../../engine/shared/taskboard.js';
import { stageTeamBranch } from '../../../engine/conversation/team/storage.js';
import { agentSessionsDir } from '../../../services/data-paths.js';
import { BranchHistoryIds } from '../domain/branch-history.js';
import { parseMonsoonSession, type MonsoonMessage, type MonsoonSession } from '../domain/session.js';
import { stageBranchDelegations, type MonsoonBranchDelegationReader } from './branch-delegations.js';
import { FileMonsoonTurnJournal } from './turn-journal.js';
import { projectBranchPendingHistory } from './branch-pending-history.js';

const sidecars = ['team', 'attachments', 'compactions', 'taskboard.json', 'branch-delegations'];
const publishOrder = [...sidecars, 'json'];

/** Commit the primary file last. A persisted manifest allows retry after interruption between renames. */
export async function publishSessionBranch(dataDir: string, source: MonsoonSession, target: string,
  delegations?: MonsoonBranchDelegationReader): Promise<MonsoonSession> {
  const root = agentSessionsDir(dataDir, source.agentId);
  const staging = path.join(root, '.branch-' + target + '.staging');
  const owner = JSON.stringify([source.agentId, source.id, source.incarnation ?? source.createdAt, target]);
  const ownerFile = path.join(staging, 'owner');
  const manifest = path.join(staging, 'publish');
  if (await exists(staging)) {
    await assertDirectory(staging);
    if (await fs.readFile(ownerFile, 'utf8') !== owner) throw new Error('分支标识已被其他会话占用');
    if (!(await exists(manifest))) await fs.rm(staging, { recursive: true });
  }
  if (!(await exists(staging))) {
    for (const suffix of [...publishOrder, 'runs', 'inputs']) {
      if (await exists(path.join(root, target + '.' + suffix))) throw new Error('分支标识已有会话数据');
    }
    // Reserve the name only after the source identity has been recorded. A crash can never leave an ownerless reservation.
    const reservation = await fs.mkdtemp(staging + '.');
    try {
      await fs.writeFile(path.join(reservation, 'owner'), owner, { flag: 'wx' });
      await fs.rename(reservation, staging);
    } finally {
      await fs.rm(reservation, { recursive: true, force: true });
    }
    try {
      await stageBranch(dataDir, source, target, root, staging, delegations);
      const suffixes = [];
      for (const suffix of publishOrder) if (await exists(path.join(staging, suffix))) suffixes.push(suffix);
      await atomicWriteFile(manifest, JSON.stringify(suffixes));
    } catch (error) {
      await fs.rm(staging, { recursive: true, force: true });
      throw error;
    }
  }
  const suffixes: unknown = JSON.parse(await fs.readFile(manifest, 'utf8'));
  if (!Array.isArray(suffixes) || suffixes.at(-1) !== 'json'
    || JSON.stringify(suffixes) !== JSON.stringify(publishOrder.filter(item => suffixes.includes(item)))) {
    throw new Error('会话分支提交记录损坏');
  }
  for (const suffix of suffixes as string[]) {
    const staged = path.join(staging, suffix), destination = path.join(root, target + '.' + suffix);
    if (await exists(staged)) {
      if (await exists(destination)) throw new Error('分支目录存在冲突');
      await fs.rename(staged, destination);
    } else if (!(await exists(destination))) throw new Error('会话分支文件缺失');
  }
  const saved = parseMonsoonSession(JSON.parse(await fs.readFile(path.join(root, target + '.json'), 'utf8')),
    { agentId: source.agentId, sessionId: target });
  await fs.rm(staging, { recursive: true });
  return saved;
}

/** The primary is published only after the final sidecar. A retry can finish the last scratch-directory cleanup. */
export async function finishBranchCleanup(dataDir: string, branch: MonsoonSession): Promise<void> {
  const staging = path.join(agentSessionsDir(dataDir, branch.agentId), '.branch-' + branch.id + '.staging');
  if (!(await exists(staging))) return;
  await assertDirectory(staging);
  const record: unknown = JSON.parse(await fs.readFile(path.join(staging, 'owner'), 'utf8'));
  const remaining = await fs.readdir(staging);
  if (!Array.isArray(record) || record[0] !== branch.agentId || record[1] !== branch.branchedFromSessionId
    || record[3] !== branch.id || remaining.some(file => file !== 'owner' && file !== 'publish')) {
    throw new Error('分支提交记录与会话不一致');
  }
  await fs.rm(staging, { recursive: true });
}

async function stageBranch(dataDir: string, source: MonsoonSession, target: string, root: string, staging: string,
  delegations?: MonsoonBranchDelegationReader) {
  const inherited = await stageBranchDelegations(dataDir, source, target, path.join(staging, 'branch-delegations'), delegations);
  const ids = new BranchHistoryIds(inherited);
  ids.values.set(source.id, target);
  const pending = await new FileMonsoonTurnJournal(dataDir).pending(source.agentId, source.id,
    source.messages, false, source.deletedMessageIds);
  const transcript = pending.length ? projectBranchPendingHistory(source, pending) : source.messages;
  ids.collect(transcript, 'messages');
  ids.collect(source.deletedMessageIds, 'deletedMessageIds');
  const owner = { agentId: source.agentId, sessionId: source.id };
  if (await exists(path.join(root, source.id + '.team'))) {
    await stageTeamBranch(dataDir, owner, { ...owner, sessionId: target }, path.join(staging, 'team'), ids);
  }
  const attachments = path.join(root, source.id + '.attachments');
  for (const file of await files(attachments, /\.(png|jpe?g|gif|webp)$/i)) {
    const { name, ext } = path.parse(file);
    await fs.mkdir(path.join(staging, 'attachments'), { recursive: true });
    await fs.copyFile(path.join(attachments, file), path.join(staging, 'attachments', ids.allocate(name) + ext));
  }
  const board = path.join(root, source.id + '.taskboard.json');
  if (await exists(board)) {
    if (!(await fs.lstat(board)).isFile()) throw new Error('任务板文件类型无效');
    const value = readTaskboard(board);
    if (value) {
      for (const task of value.tasks) ids.allocate(task.id);
      await fs.writeFile(path.join(staging, 'taskboard.json'), JSON.stringify(ids.rewrite(value)));
    }
  }
  const now = new Date().toISOString();
  const identity = { id: target, branchedFromSessionId: source.id, incarnation: randomUUID(), createdAt: now };
  const archives = path.join(root, source.id + '.compactions');
  for (const name of await files(archives, /\.json$/i)) {
    const archive = JSON.parse(await fs.readFile(path.join(archives, name), 'utf8'));
    if (archive.version !== 1 || !Array.isArray(archive.context)) throw new Error('会话压缩记录损坏');
    const saved = parseMonsoonSession(archive.session, owner);
    ids.collect(saved.messages, 'messages');
    ids.collect(archive.context);
    await fs.mkdir(path.join(staging, 'compactions'), { recursive: true });
    const archived = { ...saved, ...identity, messages: copyMessages(saved.messages, ids),
      deletedMessageIds: ids.rewriteIds(saved.deletedMessageIds) };
    const stamp = /^(\d+)-/.exec(name)?.[1] ?? String(Date.parse(archive.archivedAt));
    await fs.writeFile(path.join(staging, 'compactions', stamp + '-' + randomUUID() + '.json'), JSON.stringify({
      ...archive, session: archived, context: ids.rewrite(archive.context) }));
  }
  const title = source.title.slice(0, 495) + ' · 分支';
  const session = parseMonsoonSession({ ...source, ...identity, title, titleManual: true, titleState: 'generated',
    messages: copyMessages(transcript, ids), deletedMessageIds: ids.rewriteIds(source.deletedMessageIds),
    updatedAt: now, lastReadAt: now, lastOpenedAt: undefined, settingsUpdatedAt: undefined, organizationRevision: 0,
    tier: source.tier === 'archived' ? 'unassigned' : source.tier, unreadCount: 0,
    revision: 1, messageRevision: 1, collaborationRevision: 0, modelUsage: undefined, tokenUsage: undefined });
  await fs.writeFile(path.join(staging, 'json'), JSON.stringify(session));
}

function copyMessages(messages: MonsoonMessage[], ids: BranchHistoryIds): MonsoonMessage[] {
  return ids.rewrite(messages).map(message => {
    const { streamingPhase, phaseElapsed, streamingTool, streamingStatus, streamingArgumentChars,
      inputReady, inputRecoveryError, ...history } = message;
    return { ...history, branchHistory: true };
  });
}

async function assertDirectory(directory: string): Promise<void> {
  if (!(await fs.lstat(directory)).isDirectory()) throw new Error('会话分支目录类型无效');
}

async function files(directory: string, pattern: RegExp): Promise<string[]> {
  if (!(await exists(directory))) return [];
  await assertDirectory(directory);
  const matches = (await fs.readdir(directory, { withFileTypes: true })).filter(item => pattern.test(item.name));
  if (matches.some(item => !item.isFile())) throw new Error('会话分支记录类型无效');
  return matches.map(item => item.name);
}

async function exists(file: string): Promise<boolean> {
  try { await fs.lstat(file); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
}
