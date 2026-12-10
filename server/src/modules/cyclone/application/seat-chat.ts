import type { CycloneExecutionSnapshot } from '../domain/operation-snapshot.js';
import type { CycloneDelegatedAskAnswer } from '../../../engine/cyclone/types.js';

export interface StartCycloneSeatChatInput {
  workshopId: string;
  seatId: string;
  mode: 'chat' | 'resume';
  text: string;
  delegatedAnswer?: CycloneDelegatedAskAnswer;
}

export interface PreparedCycloneSeatChat {
  execution: CycloneExecutionSnapshot;
  run(onEvent?: (event: unknown) => void): Promise<void>;
  dispose(cause?: unknown): Promise<void>;
}

export interface CycloneSeatChatPort {
  prepare(input: StartCycloneSeatChatInput): Promise<PreparedCycloneSeatChat>;
}
