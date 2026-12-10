import type { CycloneDispatch, DispatchActivityPhase } from './dispatch-timeline';

export interface CycloneStreamState {
  phase: DispatchActivityPhase;
  startedAt?: number;
  copySeed?: string | number;
  /** Advance only when the turn enters a phase, including after an intervening tool. */
  copyPhaseVisits?: Partial<Record<DispatchActivityPhase, number>>;
  elapsedSeconds?: number;
  tool?: string;
  target?: string;
  argumentChars?: number;
}

/** Time local stream phases from accepted events, realigning to authoritative elapsed samples. */
export function markCyclonePhase(current: CycloneStreamState | undefined, phase: DispatchActivityPhase,
  detail: Omit<CycloneStreamState, 'phase' | 'startedAt' | 'copySeed' | 'copyPhaseVisits'> = {}, elapsedMs?: number): CycloneStreamState {
  const now = Date.now();
  const samePhase = current?.phase === phase && current.tool === detail.tool;
  const sampled = elapsedMs !== undefined && Number.isFinite(elapsedMs) && elapsedMs >= 0 ? elapsedMs : undefined;
  const startedAt = sampled === undefined ? (samePhase ? current.startedAt ?? now : now) : now - sampled;
  const visits = current?.copyPhaseVisits ?? (current ? { [current.phase]: 1 } : {});
  return {
    phase, ...detail,
    startedAt,
    copySeed: current?.copySeed ?? current?.startedAt ?? startedAt,
    copyPhaseVisits: current?.phase === phase ? visits : { ...visits, [phase]: (visits[phase] ?? 0) + 1 },
    ...(sampled === undefined ? {} : { elapsedSeconds: Math.floor(sampled / 1000) }),
  };
}

/** An asynchronous dispatch only supplies server-reported elapsed samples, not a phase start timestamp. */
export function dispatchStreamFeedback(item: CycloneDispatch): CycloneStreamState | undefined {
  if (item.status === 'queued') return { phase: 'waiting-agent' };
  return item.status === 'running' && item.activity ? { ...item.activity, copySeed: item.id } : undefined;
}
