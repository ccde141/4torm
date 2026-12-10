import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { historyRevision } from '../domain/history-revision.js';
import { frameworkError } from '../../../engine/shared/framework-error.js';
import { retireRecallSession } from '../../../engine/shared/memory-recall/index.js';
import { atomicWriteFile } from '../../../engine/shared/atomic-io.js';
import { agentSessionFile, agentSessionsDir } from '../../../services/data-paths.js';
import { branchDelegationsFile, type MonsoonBranchDelegationReader } from './branch-delegations.js';
import { finishBranchCleanup, publishSessionBranch } from './session-branch.js';
import { isMonsoonBranchTargetId } from '../domain/session.js';
import {
  parseMonsoonSession, sessionUnread, type MonsoonMessage, type MonsoonSession, type MonsoonTokenUsage,
  type SessionWriteMode,
} from '../domain/session.js';
import { readSessionProjection, sessionFingerprint, sessionMeta, sessionSummary, type SessionIndexEntry } from './session-index.js';
import { recordModelRequest, type CurrentInputEstimate, type ModelRequestUsage } from '../../../engine/shared/model-request-usage.js';
import { DEFAULT_MONSOON_COLLABORATION_MODE, type MonsoonCollaborationMode } from '../../../shared/monsoon-collaboration.js';
import type { MonsoonSessionOrganization, MonsoonSessionTier } from '../../../shared/monsoon-session-organization.js';

export class SessionRevisionConflictError extends Error {
  constructor(readonly current: MonsoonSession) {
    super('会话已被其他操作更新');
    this.name = 'SessionRevisionConflictError';
  }
}

const sessionQueues = new Map<string, Promise<unknown>>();

export class FileMonsoonSessionRepository {
  constructor(private readonly dataDir: string, private readonly branchDelegations?: MonsoonBranchDelegationReader) {}

  branch(agentId: string, sessionId: string, targetId: string): Promise<MonsoonSession | null> {
    if (!isMonsoonBranchTargetId(targetId) || targetId.toLowerCase() === sessionId.toLowerCase()) {
      throw new Error('分支会话标识无效');
    }
    return this.lock(agentId, async () => {
      const existing = await this.read(agentId, targetId);
      if (existing) {
        if (existing.branchedFromSessionId !== sessionId) throw new Error('会话已经存在');
        await finishBranchCleanup(this.dataDir, existing);
        await this.upsertIndex(existing);
        return existing;
      }
      const source = await this.read(agentId, sessionId);
      if (!source) return null;
      const branch = await publishSessionBranch(this.dataDir, source, targetId, this.branchDelegations);
      await this.upsertIndex(branch);
      return branch;
    });
  }

  get(agentId: string, sessionId: string): Promise<MonsoonSession | null> {
    return this.read(agentId, sessionId);
  }

  list(agentId: string, includeMessages = false): Promise<MonsoonSession[]> {
    return this.lock(agentId, () => this.readList(agentId, includeMessages));
  }

  organize(agentId: string, sessionId: string, action: 'open' | MonsoonSessionTier):
    Promise<(MonsoonSessionOrganization & { previousOpenedAt?: string }) | null> {
    return this.lock(agentId, async () => {
      const current = await this.read(agentId, sessionId);
      if (!current) return null;
      const previousOpenedAt = current.lastOpenedAt;
      if (action === 'open' || current.tier !== action) {
        if (action === 'open') current.lastOpenedAt = new Date().toISOString();
        else {
          current.tier = action;
          current.settingsUpdatedAt = new Date().toISOString();
        }
        current.organizationRevision = (current.organizationRevision ?? 0) + 1;
        await this.write(current);
        await this.upsertIndex(current);
      }
      return { id: sessionId, agentId, tier: current.tier ?? 'unassigned',
        organizationRevision: current.organizationRevision ?? 0, lastOpenedAt: current.lastOpenedAt,
        settingsUpdatedAt: current.settingsUpdatedAt,
        ...(action === 'open' ? { previousOpenedAt } : {}) };
    });
  }

  markRead(agentId: string, sessionId: string, lastReadAt: string): Promise<{ lastReadAt?: string; unreadCount: number } | null> {
    return this.lock(agentId, async () => {
      const current = await this.read(agentId, sessionId);
      if (!current) return null;
      const saved = readMetadata(current, { ...current, lastReadAt });
      saved.unreadCount = sessionUnread(saved);
      await this.write(saved);
      await this.upsertIndex(saved);
      return { lastReadAt: saved.lastReadAt, unreadCount: saved.unreadCount };
    });
  }

  setCollaborationMode(agentId: string, sessionId: string, collaborationMode: MonsoonCollaborationMode) {
    return this.lock(agentId, async () => {
      let current = await this.read(agentId, sessionId);
      if (!current) return null;
      const collaborationRevision = current.collaborationRevision ?? 0;
      if (current.collaborationMode !== collaborationMode) {
        const effectiveMode = current.collaborationMode ?? DEFAULT_MONSOON_COLLABORATION_MODE;
        current = { ...current, collaborationMode, collaborationRevision: collaborationRevision + 1,
          settingsUpdatedAt: effectiveMode === collaborationMode ? current.settingsUpdatedAt : new Date().toISOString() };
        await this.write(current);
        await this.upsertIndex(current);
      }
      return { id: sessionId, agentId, revision: current.revision, collaborationMode,
        collaborationRevision: current.collaborationRevision ?? 0, settingsUpdatedAt: current.settingsUpdatedAt };
    });
  }

  listMetadata(agentId: string): Promise<Array<{ id: string; title: string; compactions?: number; sourceVersion?: string }>> {
    return this.lock(agentId, async () => (await this.readIndex(agentId)).map(entry =>
      typeof entry === 'string' ? { id: entry, title: '' } : { id: entry.i, title: entry.t, compactions: entry.cp, sourceVersion: entry.sv }));
  }

  titles(agentId: string): Promise<ReadonlyMap<string, string>> {
    return this.lock(agentId, async () => {
      const index = await this.readIndex(agentId);
      return new Map(index.flatMap(entry => typeof entry !== 'string'
        ? [[entry.i, entry.t] as const] : []));
    });
  }

  /** A derived estimate never changes a conversation revision or its canonical transcript. */
  cacheInputEstimate(session: MonsoonSession, estimate: CurrentInputEstimate | undefined): Promise<void> {
    if (!estimate || estimate.active || estimate.contextRevision !== session.messageRevision
      || estimate.model !== session.model) return Promise.resolve();
    return this.lock(session.agentId, async () => {
      const index = await this.readIndex(session.agentId, false);
      const entry = index.find(item => typeof item !== 'string' && item.i === session.id);
      if (!entry || typeof entry === 'string' || !entry.d
        || entry.d.messageRevision !== session.messageRevision || entry.d.incarnation !== session.incarnation
        || entry.d.model !== estimate.model || entry.d.collaborationRevision !== session.collaborationRevision
        || entry.d.collaborationMode !== session.collaborationMode) return;
      entry.ce = estimate;
      await this.writeIndex(session.agentId, index);
    });
  }

  create(value: unknown): Promise<MonsoonSession> {
    const { collaborationRevision: _collaborationRevision, lastOpenedAt: _lastOpenedAt,
      settingsUpdatedAt: _settingsUpdatedAt,
      branchedFromSessionId: _branchedFromSessionId, ...session } = parseMonsoonSession(value);
    return this.lock(session.agentId, async () => {
      if (await this.read(session.agentId, session.id)) throw new Error('会话已经存在');
      const created: MonsoonSession = { ...session, messages: session.messages.map(ownMessage),
        tier: 'unassigned', organizationRevision: 0,
        revision: 1, messageRevision: 1, historyRevision: 0, incarnation: randomUUID() };
      await this.write(created);
      await this.upsertIndex(created);
      return created;
    });
  }

  replace(
    value: unknown, expectedRevision: number, mode: SessionWriteMode,
    options?: { clearTokenUsage?: boolean; signal?: AbortSignal },
  ): Promise<MonsoonSession> {
    const incoming = parseMonsoonSession(value);
    return this.lock(incoming.agentId, async () => {
      options?.signal?.throwIfAborted();
      const current = await this.read(incoming.agentId, incoming.id);
      if (!current) throw new Error('会话不存在');
      if (current.revision !== expectedRevision) throw new SessionRevisionConflictError(current);
      const merged = mode === 'read' ? readMetadata(current, incoming)
        : mode === 'rename' ? rename(current, incoming)
          : content(current, incoming, options?.clearTokenUsage === true);
      // Read observations must not invalidate the revision held by an active model turn.
      const activityChanged = mode === 'content' || (mode === 'rename' && merged.title !== current.title);
      const saved = { ...merged, revision: current.revision + (mode === 'read' ? 0 : 1),
        messageRevision: current.messageRevision + (mode === 'content' ? 1 : 0),
        updatedAt: activityChanged ? new Date().toISOString() : current.updatedAt };
      saved.unreadCount = sessionUnread(saved);
      if (options?.clearTokenUsage) {
        // A context commit has one point of no return. Prepare its recoverable projection first.
        await this.upsertIndex(saved, false);
        await this.write(saved, options.signal);
      } else {
        await this.write(saved, options?.signal);
        await this.upsertIndex(saved);
      }
      if (saved.historyRevision !== current.historyRevision) await retireRecallSession(this.dataDir,
        { agentId: saved.agentId, sessionId: saved.id });
      return saved;
    });
  }

  /** Usage is a live observation, so updating it must not invalidate a pending message save. */
  updateTokenUsage(
    agentId: string, sessionId: string, usage: MonsoonTokenUsage | null,
    expectedRevision?: number,
  ): Promise<MonsoonSession> {
    return this.lock(agentId, async () => {
      const current = await this.read(agentId, sessionId);
      if (!current) throw new Error('会话不存在');
      if (expectedRevision !== undefined && current.revision !== expectedRevision) {
        throw new SessionRevisionConflictError(current);
      }
      const updated = { ...current };
      if (usage) updated.tokenUsage = usage; else delete updated.tokenUsage;
      const validated = parseMonsoonSession(updated, { agentId, sessionId });
      await this.write(validated);
      await this.upsertIndex(validated);
      return validated;
    });
  }

  updateModelUsage(agentId: string, sessionId: string, request: ModelRequestUsage): Promise<MonsoonSession> {
    return this.lock(agentId, async () => {
      const current = await this.read(agentId, sessionId);
      if (!current) throw new Error('会话不存在');
      const updated = { ...current, modelUsage: recordModelRequest(current.modelUsage, request),
        ...(request.purpose === 'conversation' && request.usage ? { tokenUsage: request.usage } : {}) };
      await this.write(updated);
      await this.upsertIndex(updated);
      return updated;
    });
  }

  delete(agentId: string, sessionId: string): Promise<boolean> {
    return this.lock(agentId, async () => {
      const current = await this.read(agentId, sessionId);
      if (!current) return false;
      const dir = agentSessionsDir(this.dataDir, agentId);
      await fs.rm(path.join(dir, `${sessionId}.taskboard.json`), { force: true });
      await fs.rm(branchDelegationsFile(this.dataDir, agentId, sessionId), { force: true });
      for (const suffix of ['attachments', 'inputs', 'team', 'runs', 'compactions']) {
        await fs.rm(path.join(dir, `${sessionId}.${suffix}`), { recursive: true, force: true });
      }
      await retireRecallSession(this.dataDir, { agentId, sessionId }, true);
      // Keep the owner discoverable until its data has been removed so a failed deletion can be retried.
      await fs.rm(agentSessionFile(this.dataDir, agentId, sessionId), { force: true });
      await this.removeIndex(agentId, sessionId);
      return true;
    });
  }

  private async read(agentId: string, sessionId: string): Promise<MonsoonSession | null> {
    try {
      const raw = JSON.parse(await fs.readFile(agentSessionFile(this.dataDir, agentId, sessionId), 'utf8'));
      return parseMonsoonSession(raw, { agentId, sessionId });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  private async readList(agentId: string, includeMessages = false): Promise<MonsoonSession[]> {
    const index = await this.readIndex(agentId);
    if (!includeMessages) return index.map(entry => {
      if (typeof entry === 'string') throw new Error('会话索引尚未恢复');
      return sessionSummary(entry);
    }).sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    const sessions: MonsoonSession[] = [];
    for (const entry of index) {
      const id = typeof entry === 'string' ? entry : entry.i;
      const session = await this.read(agentId, id);
      if (session) sessions.push(session);
    }
    const ordered = sessions.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    return ordered;
  }

  private async write(session: MonsoonSession, signal?: AbortSignal): Promise<void> {
    const dir = agentSessionsDir(this.dataDir, session.agentId);
    await fs.mkdir(dir, { recursive: true });
    await atomicWriteFile(agentSessionFile(this.dataDir, session.agentId, session.id),
      JSON.stringify(session, null, 2), signal);
  }

  private async upsertIndex(session: MonsoonSession, committed = true): Promise<void> {
    const entries = await this.readIndex(session.agentId, false, session);
    const index = entries.findIndex(item => (typeof item === 'string' ? item : item.i) === session.id);
    const prior = entries[index];
    const fingerprint = committed
      ? await sessionFingerprint(agentSessionFile(this.dataDir, session.agentId, session.id)) : undefined;
    const entry = sessionMeta(session, fingerprint);
    if (prior && typeof prior !== 'string' && prior.d?.messageRevision === session.messageRevision
      && prior.d.model === session.model && prior.d.incarnation === session.incarnation
      && prior.d.collaborationRevision === session.collaborationRevision
      && prior.d.collaborationMode === session.collaborationMode) entry.ce = prior.ce;
    if (index >= 0) entries[index] = entry; else entries.push(entry);
    entries.sort((a, b) => (typeof b === 'string' ? '' : b.u).localeCompare(typeof a === 'string' ? '' : a.u));
    await this.writeIndex(session.agentId, entries);
  }

  private async removeIndex(agentId: string, sessionId: string): Promise<void> {
    const index = await this.readIndex(agentId, false);
    await this.writeIndex(agentId, index.filter(item => (typeof item === 'string' ? item : item.i) !== sessionId));
  }

  private async readIndex(agentId: string, persistRecovery = true, replacing?: MonsoonSession): Promise<SessionIndexEntry[]> {
    const projection = await readSessionProjection(this.dataDir, agentId, id => this.read(agentId, id), replacing);
    if (persistRecovery && projection.recovered) await this.writeIndex(agentId, projection.entries);
    return projection.entries;
  }

  private async writeIndex(agentId: string, value: SessionIndexEntry[]): Promise<void> {
    await fs.mkdir(agentSessionsDir(this.dataDir, agentId), { recursive: true });
    await atomicWriteFile(this.indexFile(agentId), JSON.stringify(value, null, 2));
  }

  private indexFile(agentId: string): string {
    return path.join(agentSessionsDir(this.dataDir, agentId), '_index.json');
  }

  private lock<T>(key: string, work: () => Promise<T>): Promise<T> {
    const identity = path.resolve(this.dataDir, 'agents', key);
    const previous = sessionQueues.get(identity);
    const pending = previous ? previous.then(work, work) : Promise.resolve().then(work);
    sessionQueues.set(identity, pending);
    return pending.finally(() => {
      if (sessionQueues.get(identity) === pending) sessionQueues.delete(identity);
    });
  }
}

function content(
  current: MonsoonSession, incoming: MonsoonSession, clearTokenUsage: boolean,
): MonsoonSession {
  const deletedMessageIds = [...new Set([...(current.deletedMessageIds ?? []), ...(incoming.deletedMessageIds ?? [])])];
  const deleted = new Set(deletedMessageIds);
  // Historical messages retain their provenance through legacy clients and later transcript edits.
  const inheritedIds = current.branchedFromSessionId
    ? new Set(current.messages.filter(message => message.branchHistory === true).map(message => message.id)) : undefined;
  incoming = { ...incoming, ...(deleted.size ? { deletedMessageIds } : {}),
    messages: incoming.messages.filter(message => !deleted.has(message.id)).map(message =>
      inheritedIds?.has(message.id) ? { ...message, branchHistory: true } : ownMessage(message)) };
  const merged = { ...incoming, title: current.title, titleManual: current.titleManual,
    tier: current.tier, organizationRevision: current.organizationRevision, lastOpenedAt: current.lastOpenedAt,
    settingsUpdatedAt: current.settingsUpdatedAt,
    branchedFromSessionId: current.branchedFromSessionId,
    collaborationMode: current.collaborationMode, collaborationRevision: current.collaborationRevision,
    titleState: current.titleState, createdAt: current.createdAt,
    incarnation: current.incarnation, historyRevision: historyRevision(current, incoming),
    lastReadAt: latestReadAt(current.lastReadAt, incoming.lastReadAt) };
  merged.modelUsage = current.modelUsage;
  if (merged.historyRevision !== (current.historyRevision ?? 0)) {
    const old = new Map(current.messages.map((message, index) => [message.id, index]));
    merged.messages = merged.messages.map((message, index) => {
      const previousIndex = old.get(message.id);
      const previous = previousIndex === undefined ? undefined : current.messages[previousIndex];
      if (message.type !== 'compact-marker' || previous?.content === message.content) return message;
      const revised = reviseCompactionSummary(message, previous);
      if (previousIndex !== undefined && previous?.type === 'compact-marker'
        && !unchangedCompactionSource(current, incoming, previousIndex, index, previous)) {
        return { ...revised, historyRevision: previous.historyRevision };
      }
      return { ...revised, historyRevision: merged.historyRevision };
    });
  }
  if (clearTokenUsage || current.tokenUsage === undefined) delete merged.tokenUsage;
  else merged.tokenUsage = current.tokenUsage;
  return merged;
}

function ownMessage(message: MonsoonMessage): MonsoonMessage {
  if (message.branchHistory === undefined) return message;
  const { branchHistory: _inherited, ...own } = message;
  return own;
}

function unchangedCompactionSource(current: MonsoonSession, incoming: MonsoonSession,
  previousIndex: number, index: number, marker: MonsoonMessage): boolean {
  const revision = current.historyRevision ?? 0;
  if ((Number(marker.historyRevision) || 0) !== revision || previousIndex !== index) return false;
  const before = current.messages.slice(0, previousIndex + 1);
  const after = [...incoming.messages.slice(0, index), marker];
  if (before.some((message, offset) => !isDeepStrictEqual(message, after[offset]))) return false;

  // Automatic compaction may take place inside an assistant row after the marker's display position.
  if (marker.execution && typeof marker.execution === 'object' && 'assistantId' in marker.execution) {
    const owner = marker.execution.assistantId;
    const savedRun = current.messages.find(message => message.id === owner || message.inputRunId === owner);
    const updatedRun = incoming.messages.find(message => message.id === owner || message.inputRunId === owner);
    if (!savedRun || !updatedRun || !isDeepStrictEqual(savedRun, updatedRun)) return false;
    before.push(savedRun);
    after.push(updatedRun);
  }
  return historyRevision({ ...current, messages: before }, { ...incoming, messages: after }) === revision;
}

function reviseCompactionSummary(message: MonsoonMessage, previous?: MonsoonMessage): MonsoonMessage {
  if (previous?.type !== 'compact-marker' || previous.contextExact !== true) return message;
  const context: unknown[] = Array.isArray(previous.nativeContext) ? previous.nativeContext : [];
  const [header, ...retained] = context;
  const prefix = '[历史压缩记录]\n';
  if (!header || typeof header !== 'object' || !('role' in header) || header.role !== 'system'
    || !('content' in header) || typeof header.content !== 'string'
    || (header.content !== previous.content && !header.content.startsWith(prefix))) {
    throw frameworkError({ code: 'MONSOON_COMPACTION_SUMMARY_INVALID', kind: 'validation',
      message: '历史摘要缺少可更新的上下文记录', source: 'monsoon.sessions', retryable: false });
  }
  const content = header.content.startsWith(prefix) ? `${prefix}${message.content}` : message.content;
  // A summary edit replaces the first system entry. Its saved retained messages keep their own content.
  return { ...message, contextExact: true, nativeContext: [{ ...header, content }, ...retained] };
}

function rename(current: MonsoonSession, incoming: MonsoonSession): MonsoonSession {
  return { ...current, title: incoming.title, titleManual: incoming.titleManual,
    titleState: incoming.titleState };
}

function readMetadata(current: MonsoonSession, incoming: MonsoonSession): MonsoonSession {
  if (!incoming.lastReadAt || !Number.isFinite(Date.parse(incoming.lastReadAt))) {
    throw new Error('会话已读时间无效');
  }
  return { ...current, lastReadAt: latestReadAt(current.lastReadAt, incoming.lastReadAt) };
}

function latestReadAt(current: string | undefined, incoming: string | undefined): string | undefined {
  if (!current || !Number.isFinite(Date.parse(current))) return incoming ?? current;
  return incoming && Date.parse(incoming) > Date.parse(current) ? incoming : current;
}
