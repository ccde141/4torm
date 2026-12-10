import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteFile } from '../../../engine/shared/atomic-io.js';
import { frameworkError } from '../../../engine/shared/framework-error.js';
import { readRecoveryRecord, type RunRecoveryIssue } from '../../../engine/shared/run-recovery.js';
import { cycloneRuntimeDir } from '../../../services/data-paths.js';
import { OperationNotifier } from '../../../engine/collaboration/operation-notifier.js';
import type {
  CycloneExecutionSnapshot,
  CycloneRunSnapshot,
  CycloneRunStatus,
} from '../domain/operation-snapshot.js';

export class CycloneRunRepository {
  private readonly latestByOperation = new Map<string, CycloneRunSnapshot>();
  private readonly recordsByRun = new Map<string, CycloneRunSnapshot>();
  private readonly continuations = new Map<string, string>();
  private readonly notifier = new OperationNotifier();
  private initializing: Promise<number> | null = null;
  private initialized = false;
  private recoveredIssues: readonly RunRecoveryIssue[] = [];

  constructor(private readonly dataDir: string) {}

  async initialize(): Promise<number> {
    if (this.initialized) return 0;
    this.initializing ??= this.load();
    try {
      return await this.initializing;
    } finally {
      this.initializing = null;
    }
  }

  recoveryIssues(): readonly RunRecoveryIssue[] { return this.recoveredIssues; }

  async start(input: CycloneExecutionSnapshot, respondingToPendingInput?: string): Promise<CycloneRunSnapshot> {
    await this.initialize();
    const previous = this.latestByOperation.get(input.operationId);
    const continuesRunId = previous && respondingToPendingInput && isResume(input.phase)
      && previous.workshopId === input.workshopId && previous.targetId === input.targetId
      && previous.targetKind === input.targetKind && this.matchesPendingInput(previous, respondingToPendingInput)
      ? previous.runId : undefined;
    const record: CycloneRunSnapshot = {
      ...parseExecution(input), status: 'running', updatedAt: input.startedAt,
      ...(continuesRunId ? { continuesRunId } : {}),
    };
    await this.persist(record);
    this.latestByOperation.set(record.operationId, record);
    this.recordsByRun.set(runKey(record), record);
    this.indexContinuation(record);
    this.publish(record);
    return structuredClone(record);
  }

  async finish(
    operationId: string,
    runId: string,
    status: Exclude<CycloneRunStatus, 'running'>,
    error?: string,
    agentIds?: string[],
    pendingInput?: string,
  ): Promise<CycloneRunSnapshot> {
    await this.initialize();
    const current = this.latestByOperation.get(identifier(operationId));
    if (!current || current.runId !== identifier(runId)) throw runChanged();
    const record: CycloneRunSnapshot = {
      ...current, status, updatedAt: new Date().toISOString(),
      ...(error ? { error: error.slice(0, 2_000) } : {}),
      ...(agentIds ? { agentIds: [...new Set(agentIds.map(identifier))] } : {}),
      ...(status === 'completed' && pendingInput ? { pendingInput } : {}),
    };
    await this.persist(record);
    this.latestByOperation.set(operationId, record);
    this.recordsByRun.set(runKey(record), record);
    this.publish(record);
    return structuredClone(record);
  }

  async latest(operationId: string): Promise<CycloneRunSnapshot | null> {
    await this.initialize();
    const record = this.latestByOperation.get(identifier(operationId));
    return record ? structuredClone(record) : null;
  }

  async get(operationId: string, runId: string): Promise<CycloneRunSnapshot | null> {
    await this.initialize();
    const operation = identifier(operationId);
    const run = identifier(runId);
    const current = await this.readOptional(runFile(this.dataDir, operation, run));
    if (current) {
      if (current.operationId !== operation || current.runId !== run) {
        throw storageError('CYCLONE_RUN_CORRUPT', '气旋运行记录身份不匹配');
      }
      return structuredClone(current);
    }
    const legacy = await this.readOptional(legacyRunFile(this.dataDir, operation));
    if (legacy && legacy.operationId !== operation) {
      throw storageError('CYCLONE_RUN_CORRUPT', '气旋运行记录身份不匹配');
    }
    return legacy?.runId === run ? structuredClone(legacy) : null;
  }

  async list(): Promise<CycloneRunSnapshot[]> {
    await this.initialize();
    return [...this.latestByOperation.values()]
      .sort((left, right) => left.operationId.localeCompare(right.operationId))
      .map(record => structuredClone(record));
  }

  async history(workshopId?: string): Promise<CycloneRunSnapshot[]> {
    await this.initialize();
    // Runs enter this projection only after their durable write succeeds. A console
    // refresh must not re-read every workshop's historical files on every poll.
    return [...this.recordsByRun.values()]
      .filter(record => workshopId === undefined || record.workshopId === workshopId)
      .map(record => structuredClone(record));
  }

  subscribe(operationId: string, runId: string, listener: () => void): () => void {
    return this.notifier.subscribe({ operationId, runId }, listener);
  }

  /** Returns the exact turn and its durable human-response successors, in that order. */
  async continuation(operationId: string, runId: string): Promise<CycloneRunSnapshot[]> {
    await this.initialize();
    const records: CycloneRunSnapshot[] = [];
    const seen = new Set<string>();
    let current: string | undefined = runId;
    while (current && !seen.has(current)) {
      seen.add(current);
      const key = runKey({ operationId, runId: current });
      const record = this.recordsByRun.get(key);
      if (!record) break;
      records.push(structuredClone(record));
      current = this.continuations.get(key);
    }
    return records;
  }

  private matchesPendingInput(record: CycloneRunSnapshot, fingerprint: string): boolean {
    for (const ancestor of this.ancestors(record)) {
      if (ancestor.pendingInput) return ancestor.pendingInput === fingerprint;
      if (ancestor.status === 'completed') return false;
    }
    return false;
  }

  private indexContinuation(record: CycloneRunSnapshot) {
    if (!record.continuesRunId) return;
    this.continuations.set(runKey({ operationId: record.operationId, runId: record.continuesRunId }), record.runId);
  }

  private publish(record: CycloneRunSnapshot) {
    for (const ancestor of this.ancestors(record)) this.notifier.publish(ancestor);
  }

  private *ancestors(first: CycloneRunSnapshot) {
    const seen = new Set<string>();
    let current: CycloneRunSnapshot | undefined = first;
    while (current && !seen.has(current.runId)) {
      seen.add(current.runId);
      yield current;
      current = current.continuesRunId
        ? this.recordsByRun.get(runKey({ operationId: current.operationId, runId: current.continuesRunId })) : undefined;
    }
  }

  private async load(): Promise<number> {
    this.latestByOperation.clear();
    this.recordsByRun.clear();
    this.continuations.clear();
    let entries: string[];
    try {
      entries = await fs.readdir(cycloneRuntimeDir(this.dataDir));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.initialized = true;
        return 0;
      }
      throw storageError('CYCLONE_RUNS_READ_FAILED', '气旋运行记录读取失败', error);
    }
    let crashed = 0;
    const issues: RunRecoveryIssue[] = [];
    for (const entry of entries.filter(name => name.endsWith('.json')).sort()) {
      const file = path.join(cycloneRuntimeDir(this.dataDir), entry);
      const record = await readRecoveryRecord(entry, 'CYCLONE_RUN_CORRUPT', issues, async () => {
        const record = await this.readOptional(file);
        if (!record) throw storageError('CYCLONE_RUNS_READ_FAILED', '气旋运行记录在读取前丢失');
        if (file !== runFile(this.dataDir, record.operationId, record.runId)
          && file !== legacyRunFile(this.dataDir, record.operationId)) {
          throw storageError('CYCLONE_RUN_CORRUPT', '气旋运行记录身份不匹配');
        }
        return record;
      });
      if (!record) continue;
      if (record.status === 'running') {
        record.status = 'crashed';
        record.updatedAt = new Date().toISOString();
        record.error = '服务重启前执行未正常收口';
        await this.persistAt(file, record);
        crashed += 1;
      }
      const previous = this.latestByOperation.get(record.operationId);
      if (!previous || compareRuns(record, previous) > 0) {
        this.latestByOperation.set(record.operationId, record);
      }
      const priorRun = this.recordsByRun.get(runKey(record));
      if (!priorRun || record.updatedAt >= priorRun.updatedAt) {
        this.recordsByRun.set(runKey(record), record);
        this.indexContinuation(record);
      }
    }
    this.recoveredIssues = issues;
    this.initialized = true;
    return crashed;
  }

  private async readOptional(file: string): Promise<CycloneRunSnapshot | null> {
    let raw: string;
    try {
      raw = await fs.readFile(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw storageError('CYCLONE_RUNS_READ_FAILED', '气旋运行记录读取失败', error);
    }
    try { return parseRecord(JSON.parse(raw)); }
    catch (error) {
      throw storageError('CYCLONE_RUN_CORRUPT', '气旋运行记录无效', error);
    }
  }

  private async persist(record: CycloneRunSnapshot): Promise<void> {
    const file = runFile(this.dataDir, record.operationId, record.runId);
    const current = await this.readOptional(file);
    if (current && (current.operationId !== record.operationId || current.runId !== record.runId)) {
      throw storageError('CYCLONE_RUN_CORRUPT', '气旋运行记录身份不匹配');
    }
    await this.persistAt(file, record);
  }

  private async persistAt(file: string, record: CycloneRunSnapshot): Promise<void> {
    try {
      await fs.mkdir(cycloneRuntimeDir(this.dataDir), { recursive: true });
      await atomicWriteFile(file, JSON.stringify(record, null, 2));
    } catch (error) {
      throw storageError('CYCLONE_RUN_WRITE_FAILED', '气旋运行记录写入失败', error);
    }
  }
}

function runKey(record: Pick<CycloneRunSnapshot, 'operationId' | 'runId'>): string {
  return `${record.operationId}\0${record.runId}`;
}

function runFile(dataDir: string, operationId: string, runId: string): string {
  const name = createHash('sha256').update(operationId).update('\0').update(runId).digest('hex');
  return path.join(cycloneRuntimeDir(dataDir), `${name}.json`);
}

function legacyRunFile(dataDir: string, operationId: string): string {
  const name = createHash('sha256').update(operationId).digest('hex');
  return path.join(cycloneRuntimeDir(dataDir), `${name}.json`);
}

function compareRuns(left: CycloneRunSnapshot, right: CycloneRunSnapshot): number {
  return left.startedAt.localeCompare(right.startedAt)
    || left.updatedAt.localeCompare(right.updatedAt)
    || left.runId.localeCompare(right.runId);
}

function parseExecution(value: CycloneExecutionSnapshot): CycloneExecutionSnapshot {
  return parseRecord({ ...value, status: 'running', updatedAt: value.startedAt });
}

function parseRecord(value: unknown): CycloneRunSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('record');
  const record = value as Partial<CycloneRunSnapshot>;
  const statuses: CycloneRunStatus[] = ['running', 'completed', 'aborted', 'failed', 'crashed'];
  const phases = ['seat-chat', 'seat-resume', 'seat-compact', 'chair-chat', 'room-intro', 'room-speak',
    'supervisor-chat', 'supervisor-resume', 'supervisor-compact'];
  if (!identifier(record.operationId) || !identifier(record.runId)
    || !identifier(record.workshopId) || !identifier(record.targetId)
    || !['seat', 'room', 'supervisor'].includes(record.targetKind ?? '')
    || !record.phase || !phases.includes(record.phase)
    || !record.status || !statuses.includes(record.status)
    || !timestamp(record.startedAt) || !timestamp(record.updatedAt)
    || (record.pendingInput !== undefined && (record.status !== 'completed' || !/^[a-f0-9]{64}$/.test(record.pendingInput)))
    || (record.continuesRunId !== undefined && (!identifier(record.continuesRunId)
      || record.continuesRunId === record.runId || !isResume(record.phase)))
    || (record.error !== undefined && typeof record.error !== 'string')
    || (record.agentIds !== undefined && (!Array.isArray(record.agentIds)
      || record.agentIds.some(id => !identifier(id))))) throw new Error('fields');
  return record as CycloneRunSnapshot;
}

function isResume(phase: CycloneRunSnapshot['phase']): boolean {
  return phase === 'seat-resume' || phase === 'supervisor-resume';
}

function identifier(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/.test(value)) {
    throw storageError('CYCLONE_RUN_ID_INVALID', '气旋运行标识无效');
  }
  return value;
}

function timestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function runChanged() {
  return frameworkError({ code: 'CYCLONE_RUN_CHANGED', kind: 'conflict',
    message: '气旋运行已经变化', source: 'cyclone.runs', retryable: false });
}

function storageError(code: string, message: string, cause?: unknown) {
  return frameworkError({ code, kind: 'io', message,
    source: 'cyclone.runs', retryable: false }, cause === undefined ? undefined : { cause });
}
