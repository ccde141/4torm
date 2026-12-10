/** Turns an existing round identifier into a repeatable, nonnegative pool offset. */
export function hashStreamSeed(seed: string | number | undefined): number {
  if (seed === undefined) return 0;
  const text = String(seed);
  let hash = 0;
  for (let index = 0; index < text.length; index++) {
    hash = ((hash << 5) - hash + text.charCodeAt(index)) | 0;
  }
  return Math.abs(hash);
}

function phraseAtBeat<T extends string>(pool: readonly T[], beat: number, seed?: string | number): T | undefined {
  if (!pool.length) return undefined;
  const hash = hashStreamSeed(seed);
  const first = hash % pool.length;
  const index = beat % pool.length;
  if (seed === undefined || pool.length < 3) return pool[(first + index) % pool.length];
  if (!index) return pool[first];

  // Keep the hashed opening at the cycle boundary, then reshuffle the rest without replacement.
  const order = [...pool];
  [order[0], order[first]] = [order[first], order[0]];
  let state = (hash ^ Math.imul(Math.floor(beat / pool.length), 0x9e3779b9)) >>> 0;
  for (let end = order.length - 1; end > 1; end--) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const swap = 1 + state % end;
    [order[end], order[swap]] = [order[swap], order[end]];
  }
  return order[index];
}

/** Short waits use two-second beats. Once a real wait reaches 5s, alternate five- and six-second slots. */
export function selectStreamMicrocopy<T extends string>(
  seconds: number | undefined, fast: readonly T[], slow: readonly T[] = [], seed?: string | number,
): T | undefined {
  const elapsed = typeof seconds === 'number' && Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  if (elapsed >= 5 && slow.length) return phraseAtBeat(slow, Math.floor((elapsed - 5) / 5.5), seed);
  if (!fast.length) return phraseAtBeat(slow, 0, seed);
  const beat = slow.length ? Math.min(fast.length - 1, Math.floor(elapsed / 2)) : Math.floor(elapsed / 5.5);
  return phraseAtBeat(fast, beat, seed);
}

export function formatStreamSeconds(seconds: number): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  if (safe < 60) return `${safe}s`;
  return `${Math.floor(safe / 60)}m ${safe % 60}s`;
}

/** Summarize explicit tool inputs. Never infer a target from model text or partial arguments. */
export function getToolTarget(args: Record<string, unknown> | undefined): string | undefined {
  if (!args) return undefined;
  const input = args.input && typeof args.input === 'object' && !Array.isArray(args.input)
    ? args.input as Record<string, unknown> : undefined;
  const value = [args.filePath, args.file_path, args.path, args.file, args.command, args.target, args.resourceId,
    args.resource_id, args.workflowId, args.sessionId, args.discussionId, args.query, args.url,
    input?.target, input?.resourceId, input?.seatId, input?.workshopId, input?.workflowId, input?.path]
    .find((item): item is string => typeof item === 'string' && !!item.trim());
  return value?.trim();
}
