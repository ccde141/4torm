import type { ContextMessage } from '../shared/types.js';
import type { ConversationInputRuntime } from './input-runtime.js';
import type { TeamHandoff } from './team/handoff.js';
import type { ReActFinishDirective } from '../shared/react/native-loop.js';

export interface ConversationReportHandoff {
  /** A transport-only signal for commits that can change a closeout wait. */
  subscribe(listener: () => void): () => void;
  state(): Promise<{ ready: boolean; outstanding: boolean }>;
  beforeModel(context: readonly ContextMessage[]): Promise<{
    messages: ContextMessage[];
    commit(): Promise<void>;
  } | undefined>;
  close(): void;
}

export async function finishWithReports(
  reports: ConversationReportHandoff, team: TeamHandoff | undefined, input: ConversationInputRuntime | null,
  signal: AbortSignal, waiting: (members?: string[]) => void,
): Promise<ReActFinishDirective> {
  while (!signal.aborted && !input?.steering.hasPending()) {
    const update = new AbortController();
    const wake = () => update.abort();
    const releaseReport = reports.subscribe(wake);
    const releaseInput = input?.subscribePending(wake);
    const interrupt = AbortSignal.any([signal, update.signal]);
    try {
      const state = await reports.state();
      if (state.ready) return { notices: [], continue: true };
      if (interrupt.aborted) continue;
      const notices = await team?.beforeFinish(interrupt, undefined, waiting) ?? [];
      if (notices.length) return { notices, continue: true };
      if (!state.outstanding) {
        if (update.signal.aborted) continue;
        break;
      }
      if (!interrupt.aborted) {
        waiting();
        const heartbeat = setInterval(waiting, 5_000);
        try {
          await new Promise<void>(resolve => {
            if (interrupt.aborted) resolve();
            else interrupt.addEventListener('abort', () => resolve(), { once: true });
          });
        } finally { clearInterval(heartbeat); }
      }
    } finally {
      releaseReport();
      releaseInput?.();
    }
  }
  return { notices: [], continue: false };
}
