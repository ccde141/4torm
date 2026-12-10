import type { LLMResult } from '../../shared/llm-bridge.js';
import { createAssistantContextMessage } from '../../shared/provider-messages.js';

export interface MeetingReasoningTarget {
  reasoning?: string;
}

export function appendMeetingReasoning(target: MeetingReasoningTarget, chunk: string): void {
  if (!chunk) return;
  target.reasoning = (target.reasoning ?? '') + chunk;
}

export function createChairAssistantMessage(
  reply: Pick<LLMResult, 'content' | 'reasoningContent' | 'reasoningEnvelope' | 'modelHistoryState'>,
) {
  return createAssistantContextMessage(reply.content, undefined, reply.reasoningContent,
    reply.reasoningEnvelope, reply.modelHistoryState);
}
