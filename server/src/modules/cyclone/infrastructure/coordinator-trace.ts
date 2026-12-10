import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteFile } from '../../../engine/shared/atomic-io.js';
import type { ReActStreamEvent } from '../../../engine/shared/react/native-loop.js';
import type { DelegationRecord } from '../../../engine/delegation/public.js';

export interface CoordinatorTraceEntry {
  seq: number; generation: number; timestamp: string;
  type: 'turn' | 'token' | 'reasoning' | 'tool-call' | 'tool-result' | 'error' | 'finish';
  text: string; tool?: string; ok?: boolean; truncated?: boolean;
}
export interface CoordinatorTraceSnapshot {
  id: string; revision: number; truncated: boolean; entries: CoordinatorTraceEntry[];
}
export type CoordinatorTraceNotice = { type: 'record'; record: DelegationRecord }
  | { type: 'trace'; trace: CoordinatorTraceSnapshot; firstSeq: number }
  | { type: 'trace-error'; id: string; message: string };

/** Cyclone-owned observation. Never wakes, acknowledges or executes a delegation. */
export class CycloneCoordinatorTrace {
  private readonly active = new Map<string, CoordinatorTraceSnapshot>();
  private readonly listeners = new Set<(notice: CoordinatorTraceNotice) => void>();
  constructor(private readonly dataDir: string) {}

  subscribe(listener: (notice: CoordinatorTraceNotice) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
  changed(record: DelegationRecord) { this.publish({ type: 'record', record }); }
  async read(id: string): Promise<CoordinatorTraceSnapshot | null> {
    const file = this.file(id);
    const live = this.active.get(id);
    if (live) return structuredClone(live);
    let raw: string;
    try { raw = await fs.readFile(file, 'utf8'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
    const value = JSON.parse(raw) as CoordinatorTraceSnapshot;
    if (value.id !== id || !Number.isSafeInteger(value.revision) || !Array.isArray(value.entries)
      || typeof value.truncated !== 'boolean' || !value.entries.every(entry => Number.isSafeInteger(entry.seq)
        && Number.isSafeInteger(entry.generation) && typeof entry.text === 'string' && typeof entry.timestamp === 'string'
        && ['turn', 'token', 'reasoning', 'tool-call', 'tool-result', 'error', 'finish'].includes(entry.type))) {
      throw new Error('统筹过程记录损坏，原文件已保留');
    }
    return value;
  }

  async begin(record: DelegationRecord) {
    if (record.feature !== 'cyclone' || this.active.has(record.id)) throw new Error('统筹观察范围或轮次冲突');
    const snapshot = await this.read(record.id) ?? { id: record.id, revision: 0, truncated: false, entries: [] };
    this.active.set(record.id, snapshot);
    let nextSeq = (snapshot.entries.at(-1)?.seq ?? 0) + 1;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending = Promise.resolve();
    let failed: unknown;
    let ended = false;
    const dirty = new Set<number>();
    const flush = () => {
      clearTimeout(timer); timer = undefined;
      if (!dirty.size || failed) return pending;
      const copy = structuredClone(snapshot);
      const entries = copy.entries.filter(entry => dirty.has(entry.seq));
      dirty.clear();
      pending = pending.then(async () => {
        if (failed) return;
        await fs.mkdir(path.dirname(this.file(record.id)), { recursive: true });
        await atomicWriteFile(this.file(record.id), JSON.stringify(copy));
        this.publish({ type: 'trace', trace: { ...copy, entries }, firstSeq: copy.entries[0]?.seq ?? nextSeq });
      }).catch(error => {
        failed = error;
        this.publish({ type: 'trace-error', id: record.id, message: '统筹过程记录保存失败' });
      });
      return pending;
    };
    const append = (type: CoordinatorTraceEntry['type'], text: string, extra: Partial<CoordinatorTraceEntry> = {}) => {
      if (ended || failed) return;
      const previous = snapshot.entries.at(-1);
      const merge = (type === 'token' || type === 'reasoning') && previous?.type === type && previous.generation === record.generation;
      const entry = merge ? previous : { seq: nextSeq++, generation: record.generation,
        timestamp: new Date().toISOString(), type, text: '', ...extra };
      const full = entry.text + text;
      entry.text = full.slice(0, 64_000);
      if (full.length > 64_000) { entry.truncated = true; snapshot.truncated = true; }
      if (!merge) snapshot.entries.push(entry);
      if (snapshot.entries.length > 512) { snapshot.entries.shift(); snapshot.truncated = true; }
      snapshot.revision++;
      dirty.add(entry.seq);
      timer ??= setTimeout(() => { void flush(); }, 250);
    };
    append('turn', '');
    await flush();
    if (failed) { this.active.delete(record.id); throw failed; }
    return {
      emit: (event: ReActStreamEvent) => {
        if (event.type === 'token' || event.type === 'reasoning') append(event.type, event.chunk);
        else if (event.type === 'tool-call') append(event.type, JSON.stringify(event.args), { tool: event.tool });
        else if (event.type === 'tool-result') append(event.type, event.result, { tool: event.tool, ok: event.ok });
        else if (event.type === 'error') append(event.type, event.message);
      },
      finish: async () => {
        if (ended) return;
        append('finish', ''); ended = true;
        await flush(); this.active.delete(record.id);
        if (failed) throw failed;
      },
    };
  }

  private file(id: string) {
    if (!/^d-[a-f0-9]{64}$/.test(id)) throw new Error('统筹调用标识无效');
    return path.join(this.dataDir, 'cyclone', 'coordinator-traces', `${id}.json`);
  }
  private publish(notice: CoordinatorTraceNotice) {
    for (const listener of this.listeners) {
      try { listener(structuredClone(notice)); } catch { /* An observer cannot interrupt execution. */ }
    }
  }
}
