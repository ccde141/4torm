import type { CoordinatorCall, CoordinatorDetail } from './coordinator-model';

export interface TraceEntry {
  seq: number; generation: number; timestamp: string;
  type: 'turn' | 'token' | 'reasoning' | 'tool-call' | 'tool-result' | 'error' | 'finish';
  text: string; tool?: string; ok?: boolean; truncated?: boolean;
}
export interface TraceSnapshot { id: string; revision: number; truncated: boolean; entries: TraceEntry[] }
export interface CoordinatorStream { record?: CoordinatorDetail & { revision?: number }; trace?: TraceSnapshot | null; error?: string }
export type CoordinatorFrame = { type: 'snapshot'; record: CoordinatorStream['record']; trace: TraceSnapshot | null }
  | { type: 'record'; record: NonNullable<CoordinatorStream['record']> }
  | { type: 'trace'; trace: TraceSnapshot; firstSeq: number }
  | { type: 'trace-error'; message: string };

export function applyCoordinatorFrame(current: CoordinatorStream, frame: CoordinatorFrame): CoordinatorStream {
  if (frame.type === 'snapshot') return { record: frame.record, trace: frame.trace };
  if (frame.type === 'trace-error') return { ...current, error: frame.message };
  if (frame.type === 'record') return (frame.record.revision ?? 0) < (current.record?.revision ?? 0)
    ? current : { ...current, record: frame.record };
  if ((current.trace?.revision ?? -1) >= frame.trace.revision) return current;
  const entries = new Map(current.trace?.entries.map(entry => [entry.seq, entry]));
  for (const entry of frame.trace.entries) entries.set(entry.seq, entry);
  return { ...current, trace: { ...frame.trace, entries: [...entries.values()]
    .filter(entry => entry.seq >= frame.firstSeq).sort((a, b) => a.seq - b.seq) } };
}

export function coordinatorSources(calls: CoordinatorCall[]) {
  const groups = new Map<string, CoordinatorCall[]>();
  for (const call of calls) {
    const source = call.source;
    const key = 'sessionId' in source ? JSON.stringify([source.agentId, source.sessionId])
      : JSON.stringify([source.feature, source.actor.type, source.actor.id, source.scopeId]);
    groups.set(key, [...(groups.get(key) ?? []), call]);
  }
  return [...groups.values()];
}
