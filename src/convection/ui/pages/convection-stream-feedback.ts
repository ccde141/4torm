export type ConvectionStreamPhase = 'llm-waiting' | 'reasoning' | 'model-output' | 'tool-preparing' | 'tool-exec';

export interface ConvectionStreamState {
  phase: ConvectionStreamPhase;
  startedAt?: number;
  /** The first observed start of the turn, independent of later clock corrections. */
  copySeed?: number;
  /** Advance only when the turn enters a phase, including after an intervening tool. */
  copyPhaseVisits?: Partial<Record<ConvectionStreamPhase, number>>;
  elapsed?: number;
  tool?: string;
  args?: Record<string, unknown>;
  argumentChars?: number;
}

/** Heartbeats carry elapsed milliseconds from the server; phase changes otherwise start on the received event. */
export function markConvectionPhase(current: ConvectionStreamState | undefined, phase: ConvectionStreamPhase,
  detail: Omit<ConvectionStreamState, 'phase' | 'startedAt' | 'copySeed' | 'copyPhaseVisits'> = {}): ConvectionStreamState {
  const now = Date.now();
  const samePhase = current?.phase === phase && current.tool === detail.tool;
  const elapsed = detail.elapsed !== undefined && Number.isFinite(detail.elapsed) && detail.elapsed >= 0 ? detail.elapsed : undefined;
  const startedAt = elapsed === undefined ? (samePhase ? current.startedAt ?? now : now) : now - elapsed;
  const visits = current?.copyPhaseVisits ?? (current ? { [current.phase]: 1 } : {});
  return {
    phase, ...detail, elapsed, startedAt, copySeed: current?.copySeed ?? current?.startedAt ?? startedAt,
    copyPhaseVisits: current?.phase === phase ? visits : { ...visits, [phase]: (visits[phase] ?? 0) + 1 },
  };
}
