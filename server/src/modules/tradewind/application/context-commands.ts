import type { MeetingIdentity } from './meeting-commands.js';

export type MeetingContextTarget = MeetingIdentity & { scope: 'public' | 'chair' };

export interface CompletedContextCommand extends MeetingIdentity {
  status: 'completed';
  messagesBefore: number;
  messagesAfter: number;
  summaryUpdated: boolean;
}

/** Outcomes describe persisted work. A busy target is rejected before starting a write. */
export interface TradewindContextCommands {
  compactNode(input: MeetingIdentity, signal?: AbortSignal): Promise<CompletedContextCommand & { runId: string }>;
  compactMeeting(input: MeetingContextTarget, signal?: AbortSignal): Promise<CompletedContextCommand & MeetingContextTarget>;
  resetMeeting(input: MeetingContextTarget, signal?: AbortSignal): Promise<CompletedContextCommand & MeetingContextTarget & { archiveId: string }>;
}
