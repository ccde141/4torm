export type ConvectionRoundKind = 'public' | 'chair';

export interface ConvectionRoundSnapshot {
  round: ConvectionRoundKind;
  runId: string;
  startedAt: string;
}

export interface ConvectionRoomActivity {
  activeRound: ConvectionRoundSnapshot | null;
  runPlan: import('./run-plan.js').ConvectionRunPlan | null;
}

export interface ConvectionSessionSnapshot {
  sessionId: string;
  title: string;
  updatedAt: string;
  activeRound: ConvectionRoundSnapshot | null;
  lastRound?: ConvectionRunSnapshot;
  pausedRunId?: string;
}

export type ConvectionRunStatus = 'running' | 'completed' | 'partial' | 'paused' | 'aborted' | 'failed' | 'crashed';
export type ConvectionRoundEndStatus = Exclude<ConvectionRunStatus, 'running' | 'crashed'>;

/** Accumulated public seat outcomes for the plan, including seats completed before a pause. */
export interface ConvectionSeatResults {
  total: number;
  completed: number;
  failed: number;
  skipped: number;
}

export interface ConvectionRunSnapshot extends ConvectionRoundSnapshot {
  sessionId: string;
  status: ConvectionRunStatus;
  updatedAt: string;
  error?: string;
  seatResults?: ConvectionSeatResults;
  /** Agents whose execution actually started during this round. */
  agentIds?: string[];
}

export interface ConvectionRunObservationPort {
  latest(sessionId: string): Promise<ConvectionRunSnapshot | null>;
}

export interface ConvectionRuntimeSource {
  snapshots(): Promise<ConvectionSessionSnapshot[]>;
}

export interface ConvectionRoundObservationPort {
  snapshot(sessionId: string): ConvectionRoundSnapshot | null;
}

export interface ConvectionRoundExecutionPort extends ConvectionRoundObservationPort {
  signal(sessionId: string, runId: string): AbortSignal;
}
