import fs from 'node:fs/promises';
import path from 'node:path';
import type { DelegationRecord } from '../../../engine/delegation/public.js';
import { atomicWriteFile } from '../../../engine/shared/atomic-io.js';
import { frameworkError } from '../../../engine/shared/framework-error.js';
import type { ReActStreamEvent } from '../../../engine/shared/react/native-loop.js';

type Kind = 'turn' | 'reasoning' | 'token' | 'tool-call' | 'tool-result' | 'error' | 'finish';
const kinds: readonly Kind[] = ['turn', 'reasoning', 'token', 'tool-call', 'tool-result', 'error', 'finish'];
const maxEntries = 256;
const maxCharacters = 12_000;

interface Entry { type: Kind; text: string; at: string; generation: number; tool?: string }
type Notice = { id: string; record?: DelegationRecord; error?: true };

export const isTradewindCoordinatorCall = (value: string) => /^d-[a-f0-9]{64}$/.test(value);

export class TradewindCoordinatorTrace {
  private readonly listeners = new Set<(notice: Notice) => void>();
  private readonly live = new Map<string, Entry[]>();

  constructor(private readonly dataDir: string) {}

  async read(id: string): Promise<Entry[]> {
    const file = this.file(id);
    const live = this.live.get(id);
    if (live) return structuredClone(live);
    try {
      const data = JSON.parse(await fs.readFile(file, 'utf8')) as { entries: Entry[]; id: string };
      if (data.id !== id || !Array.isArray(data.entries) || !data.entries.every(entry =>
        kinds.includes(entry.type) && typeof entry.text === 'string' && typeof entry.at === 'string'
        && Number.isSafeInteger(entry.generation))) throw new Error('Invalid coordinator trace');
      return data.entries;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw frameworkError({ code: 'TRADEWIND_COORDINATOR_TRACE_READ_FAILED', kind: 'io',
        source: 'tradewind.coordinator', message: '信风统筹轨迹读取失败，原记录已保留', retryable: false }, { cause: error });
    }
  }

  subscribe(listener: (notice: Notice) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  changed(record: DelegationRecord) {
    if (record.feature === 'tradewind') this.publish({ id: record.id, record });
  }

  async begin(record: DelegationRecord) {
    const { id, generation } = record;
    if (record.feature !== 'tradewind' || this.live.has(id)) throw new Error('Unexpected Tradewind coordinator turn');
    const entries = await this.read(id);
    const file = this.file(id);
    this.live.set(id, entries);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending = Promise.resolve();
    let failure: unknown;
    let ended = false;
    const save = () => {
      clearTimeout(timer);
      timer = undefined;
      const serialized = JSON.stringify({ id, entries });
      pending = pending.then(async () => {
        if (failure) return;
        await fs.mkdir(path.dirname(file), { recursive: true });
        await atomicWriteFile(file, serialized);
        this.publish({ id });
      }).catch(error => {
        failure = error;
        this.publish({ id, error: true });
      });
      return pending;
    };
    const append = (type: Kind, text = '', tool?: string) => {
      if (ended || failure) return;
      const last = entries.at(-1);
      if ((type === 'token' || type === 'reasoning') && last?.type === type && last.generation === generation) {
        last.text = (last.text + text).slice(0, maxCharacters);
      } else {
        entries.push({ type, text: text.slice(0, maxCharacters), at: new Date().toISOString(), generation,
          ...(tool ? { tool } : {}) });
        if (entries.length > maxEntries) entries.shift();
      }
      timer ??= setTimeout(() => { void save(); }, 250);
    };
    append('turn');
    await save();
    if (failure) { this.live.delete(id); throw failure; }
    return {
      emit(event: ReActStreamEvent) {
        switch (event.type) {
          case 'reasoning':
          case 'token': append(event.type, event.chunk); break;
          case 'tool-call': append(event.type, JSON.stringify(event.args), event.tool); break;
          case 'tool-result': append(event.type, event.result, event.tool); break;
          case 'error': append(event.type, event.message); break;
        }
      },
      finish: async () => {
        if (ended) return;
        append('finish');
        ended = true;
        await save();
        this.live.delete(id);
        if (failure) throw failure;
      },
    };
  }

  private file(id: string) {
    if (!isTradewindCoordinatorCall(id)) throw new Error('Invalid Tradewind coordinator id');
    return path.join(this.dataDir, 'tradewind', 'coordinator-traces', `${id}.json`);
  }

  private publish(notice: Notice) {
    for (const listener of this.listeners) {
      try { listener(notice); } catch { /* Observation is isolated from execution. */ }
    }
  }
}
