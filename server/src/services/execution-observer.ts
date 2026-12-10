import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteFile } from '../engine/shared/atomic-io.js';
import type {
  ObservationKind,
  ObservationScope,
  ObservationStatus,
  ObservationStream,
  ObservationTerminalStatus,
  ObservationViewer,
  VisualObservationState,
} from './execution-observation-contract.js';
import { frameworkError, type FrameworkErrorKind } from '../engine/shared/framework-error.js';

export type {
  ObservationKind,
  ObservationScope,
  ObservationStatus,
  ObservationStream,
  ObservationTerminalStatus,
  ObservationViewer,
  VisualObservationState,
} from './execution-observation-contract.js';

export const OBSERVATION_PROMOTION_MS = 5_000;
const MAX_OUTPUT_CHARS = 60_000;

export interface ExecutionObservation {
  id: string;
  scope: ObservationScope;
  ownerId: string;
  surfaceId?: string;
  kind: ObservationKind;
  viewer: ObservationViewer;
  command: string;
  startedAt: number;
  finishedAt?: number;
  status: ObservationStatus;
  exitCode?: number;
  error?: string;
  errorCode?: string;
  errorKind?: FrameworkErrorKind;
  progress?: string;
  outputTruncated?: boolean;
  /** 已明确脱离调用方的终端任务立即进入任务板，不再等待时间门槛。 */
  promoted?: boolean;
  output: Array<{ stream: ObservationStream; text: string }>;
  viewerState?: VisualObservationState;
}

export interface ObservationStart {
  scope: ObservationScope;
  ownerId: string;
  surfaceId?: string;
  command: string;
  kind?: ObservationKind;
  viewer?: ObservationViewer;
}

export interface ObservationFinish {
  status: ObservationTerminalStatus;
  exitCode?: number;
  error?: string;
  errorCode?: string;
  errorKind?: FrameworkErrorKind;
}

export class ExecutionObserver {
  private readonly entries = new Map<string, ExecutionObservation>();
  private persistenceFile?: string;
  private persistTimer?: NodeJS.Timeout;

  constructor(private readonly now: () => number = Date.now) {}

  start(input: ObservationStart): ExecutionObservation {
    const entry: ExecutionObservation = {
      id: randomUUID(),
      scope: input.scope,
      ownerId: input.ownerId,
      surfaceId: input.surfaceId,
      kind: input.kind ?? 'terminal',
      viewer: input.viewer ?? input.kind ?? 'terminal',
      command: input.command,
      startedAt: this.now(),
      status: 'running',
      output: [],
    };
    this.entries.set(entry.id, entry);
    this.schedulePersist();
    return entry;
  }

  append(id: string, stream: ObservationStream, text: string): void {
    const entry = this.entries.get(id);
    if (!entry || entry.status !== 'running' || !text) return;
    entry.output.push({ stream, text });
    this.trimOutput(entry);
    entry.progress = latestOutputLine(entry.output);
    this.schedulePersist();
  }

  requestCancellation(id: string): boolean {
    const entry = this.entries.get(id);
    if (!entry || !isActive(entry.status) || entry.status === 'cancelling') return false;
    entry.status = 'cancelling';
    this.schedulePersist(true);
    return true;
  }

  promote(id: string): boolean {
    const entry = this.entries.get(id);
    if (!entry || entry.promoted) return false;
    entry.promoted = true;
    this.schedulePersist(true);
    return true;
  }

  finish(id: string, input: ObservationFinish): void {
    const entry = this.entries.get(id);
    if (!entry || !isActive(entry.status)) return;
    entry.status = input.status;
    entry.finishedAt = this.now();
    if (input.exitCode !== undefined) entry.exitCode = input.exitCode;
    if (input.error) entry.error = input.error;
    if (input.errorCode) entry.errorCode = input.errorCode;
    if (input.errorKind) entry.errorKind = input.errorKind;
    this.schedulePersist(true);
  }

  updateViewer(id: string, viewerState: VisualObservationState): void {
    const entry = this.entries.get(id);
    if (!entry || entry.viewer === 'terminal' || !isActive(entry.status)) return;
    entry.viewerState = viewerState;
    entry.status = viewerState.control === 'human' ? 'waiting' : 'running';
    this.schedulePersist();
  }

  listActive(scope: ObservationScope, ownerId: string): ExecutionObservation[] {
    return [...this.entries.values()]
      .filter(entry => entry.scope === scope && entry.ownerId === ownerId && isActive(entry.status))
      .sort((a, b) => b.startedAt - a.startedAt);
  }

  list(scope: ObservationScope, ownerId: string): ExecutionObservation[] {
    return [...this.entries.values()]
      .filter(entry => entry.scope === scope && entry.ownerId === ownerId && (isActive(entry.status) && entry.viewer !== 'terminal' || this.isPromoted(entry)))
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, 12);
  }

  get(id: string): ExecutionObservation | undefined {
    return this.entries.get(id);
  }

  getForOwner(id: string, scope: ObservationScope, ownerId: string): ExecutionObservation | undefined {
    const entry = this.entries.get(id);
    const visible = entry && (entry.viewer !== 'terminal' && isActive(entry.status) || this.isPromoted(entry));
    if (!entry || entry.scope !== scope || entry.ownerId !== ownerId || !visible) return undefined;
    return entry;
  }

  async restore(file: string): Promise<number> {
    this.persistenceFile = undefined;
    const recovered = await readEntries(file);
    const now = this.now();
    let crashed = 0;
    for (const entry of recovered) {
      entry.kind ??= 'terminal';
      entry.viewer ??= 'terminal';
      this.trimOutput(entry);
      if (isActive(entry.status)) {
        entry.status = 'crashed';
        entry.finishedAt = now;
        entry.error = '应用重启，执行状态未知';
        entry.errorCode = 'EXECUTION_INTERRUPTED_BY_RESTART';
        entry.errorKind = 'internal';
        crashed++;
      }
    }
    if (crashed) await this.persist(file, recovered);
    for (const entry of recovered) this.entries.set(entry.id, entry);
    this.persistenceFile = file;
    return crashed;
  }

  async flush(): Promise<void> {
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = undefined;
    await this.persist();
  }

  private schedulePersist(immediate = false): void {
    if (!this.persistenceFile) return;
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = setTimeout(() => {
      this.persistTimer = undefined;
      void this.persist().catch(error => console.error('[execution-observer] persist failed:', error));
    }, immediate ? 0 : 250);
  }

  private async persist(file = this.persistenceFile, entries: Iterable<ExecutionObservation> = this.entries.values()): Promise<void> {
    if (!file) return;
    await fs.mkdir(path.dirname(file), { recursive: true });
    await atomicWriteFile(file, JSON.stringify(
      [...entries].filter(entry => isActive(entry.status) || this.isPromoted(entry)).slice(-120),
    ));
  }

  private isPromoted(entry: ExecutionObservation): boolean {
    if (entry.promoted) return true;
    const endedAt = entry.finishedAt ?? this.now();
    return endedAt - entry.startedAt >= OBSERVATION_PROMOTION_MS;
  }

  private trimOutput(entry: ExecutionObservation): void {
    let total = entry.output.reduce((sum, chunk) => sum + chunk.text.length, 0);
    while (total > MAX_OUTPUT_CHARS) {
      const first = entry.output[0];
      const excess = total - MAX_OUTPUT_CHARS;
      if (first.text.length <= excess) {
        total -= first.text.length;
        entry.output.shift();
      } else {
        // Keep the newest evidence even when a process writes one oversized chunk.
        let offset = excess;
        const code = first.text.charCodeAt(offset);
        if (code >= 0xdc00 && code <= 0xdfff) offset += 1;
        first.text = first.text.slice(offset);
        total -= offset;
      }
      entry.outputTruncated = true;
    }
  }
}

async function readEntries(file: string): Promise<ExecutionObservation[]> {
  let raw: string;
  try { raw = await fs.readFile(file, 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  try {
    const entries: unknown = JSON.parse(raw.replace(/^\uFEFF/, ''));
    if (!Array.isArray(entries) || !entries.every(isObservation)) throw new Error('Invalid observation store');
    return entries;
  } catch (error) {
    throw frameworkError({ code: 'EXECUTION_OBSERVATIONS_CORRUPT', kind: 'io', message: '执行观察记录损坏',
      source: 'execution-observer', retryable: false }, { cause: error });
  }
}

function isObservation(value: unknown): value is ExecutionObservation {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Partial<ExecutionObservation>;
  return typeof entry.id === 'string' && (entry.scope === 'conversation' || entry.scope === 'cyclone')
    && typeof entry.ownerId === 'string' && typeof entry.command === 'string' && typeof entry.startedAt === 'number'
    && (entry.surfaceId === undefined || typeof entry.surfaceId === 'string')
    && ['running', 'waiting', 'cancelling', 'completed', 'failed', 'cancelled', 'crashed'].includes(entry.status ?? '') && Array.isArray(entry.output)
    && entry.output.every(item => item && (item.stream === 'stdout' || item.stream === 'stderr') && typeof item.text === 'string')
    && (entry.kind === undefined || ['terminal', 'browser', 'computer'].includes(entry.kind))
    && (entry.viewer === undefined || ['terminal', 'browser', 'computer'].includes(entry.viewer))
    && (entry.errorCode === undefined || typeof entry.errorCode === 'string')
    && (entry.errorKind === undefined || ['validation', 'not_found', 'conflict', 'permission', 'cancelled', 'provider', 'protocol', 'timeout', 'tool', 'io', 'internal'].includes(entry.errorKind))
    && (entry.progress === undefined || typeof entry.progress === 'string')
    && (entry.outputTruncated === undefined || typeof entry.outputTruncated === 'boolean')
    && (entry.promoted === undefined || typeof entry.promoted === 'boolean');
}

function isActive(status: ObservationStatus): boolean {
  return status === 'running' || status === 'waiting' || status === 'cancelling';
}

function latestOutputLine(output: ExecutionObservation['output']): string | undefined {
  let line = '';
  let latest = '';
  for (const { text } of output) {
    for (const char of text) {
      if (char === '\r' || char === '\n') { if (line.trim()) latest = line; line = ''; continue; }
      line += char;
    }
  }
  if (line.trim()) latest = line;
  // Build ESC dynamically so the ANSI matcher stays explicit without embedding
  // a control character in a regex literal (which ESLint correctly rejects).
  const ansiSequence = new RegExp(`${String.fromCharCode(27)}\\[[0-?]*[ -/]*[@-~]`, 'g');
  const normalized = latest.replace(ansiSequence, '').trim().replace(/\s+/g, ' ');
  return normalized ? normalized.slice(-180) : undefined;
}

export const executionObserver = new ExecutionObserver();
