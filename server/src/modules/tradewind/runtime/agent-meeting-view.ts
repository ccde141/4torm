import type { TokenUsageProgress } from '../../../engine/tradewind/execution/token-usage.js';
import type { MeetingMessage, MeetingMessageActor } from '../../../engine/tradewind/execution/meeting-session.js';

export type PublicMeetingMessage = Pick<MeetingMessage, 'speaker' | 'content' | 'timestamp' | 'actor'>;

interface MeetingSchedule {
  runId?: string;
  chairAgentId: string;
  chairNodeId: string | null;
  participantOrder: string[];
  candidateNodeIds: string[];
}

interface Base {
  workflowId: string; executionId: string; nodeId: string; limit: number;
  round: number; phase: string; busy: boolean;
  tokenUsage?: TokenUsageProgress;
  schedule?: MeetingSchedule;
}

type Input = Base & (
  | { scope: 'public'; messages: PublicMeetingMessage[];
    streamingCurrent?: { speaker: string; content: string } | null }
  | { scope: 'chair'; messages: Array<{ role: string; content: string }>; streamingCurrent?: null }
);

export function projectAgentMeetingConversation(input: Input) {
  const visible = input.scope === 'chair'
    ? input.messages.filter(message => message.role === 'user' || message.role === 'assistant')
    : input.messages;
  const selected = visible.slice(-input.limit);
  const perMessage = Math.min(4_000, Math.floor(4_500 / Math.max(1, selected.length)));
  const messages = selected.map(message => ({
    ...(input.scope === 'chair' ? { role: (message as { role: string }).role }
      : { speaker: (message as { speaker: string }).speaker,
        timestamp: (message as { timestamp: number }).timestamp,
        ...projectActor((message as PublicMeetingMessage).actor) }),
    content: message.content.slice(0, perMessage),
    ...(message.content.length > perMessage ? { truncated: true } : {}),
  }));
  const streaming = input.scope === 'public' ? input.streamingCurrent : null;
  return {
    workflowId: input.workflowId, executionId: input.executionId, nodeId: input.nodeId,
    scope: input.scope, round: input.round, phase: input.phase, busy: input.busy,
    ...input.schedule,
    tokenUsage: input.tokenUsage,
    messages, totalMessages: visible.length, hasEarlierMessages: visible.length > selected.length,
    currentMessage: streaming ? {
      speaker: streaming.speaker, content: streaming.content.slice(-1_000), complete: false,
      ...(streaming.content.length > 1_000 ? { truncated: true } : {}),
    } : null,
  };
}

function projectActor(actor: MeetingMessageActor | undefined) {
  if (!actor || typeof actor.id !== 'string' || !['human', 'agent', 'system'].includes(actor.type)) return {};
  return { actor: { type: actor.type, id: actor.id } };
}
