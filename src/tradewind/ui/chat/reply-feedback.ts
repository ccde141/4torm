export type ReplyPhase = 'waiting' | 'reasoning' | 'streaming' | 'tool-preparing' | 'tool-exec';

export interface ReplyFeedback {
  phase: ReplyPhase;
  startedAt?: number | string;
  /** Presentation anchor when a transition is known before the provider reports timing. */
  copySeed?: number;
  tool?: string;
  target?: string;
  argumentChars?: number;
}

/** Further chunks in the same phase must not restart the clock or erase tool details. */
export function advanceReplyFeedback(previous: ReplyFeedback | undefined, next: ReplyFeedback): ReplyFeedback {
  const same = previous?.phase === next.phase && (!next.tool || !previous.tool || previous.tool === next.tool);
  if (!same) return next;
  const result = { ...previous, ...next, startedAt: previous.startedAt ?? next.startedAt };
  return result.tool === previous.tool && result.target === previous.target
    && result.argumentChars === previous.argumentChars && result.startedAt === previous.startedAt
    && result.copySeed === previous.copySeed ? previous : result;
}

/** Provider heartbeats report milliseconds since actual work began. */
export function reportedReplyStart(observedAt: number | undefined, elapsed: number | undefined): number | undefined {
  return typeof observedAt === 'number' && Number.isFinite(observedAt)
    && typeof elapsed === 'number' && Number.isFinite(elapsed) && elapsed >= 0 ? observedAt - elapsed : undefined;
}
