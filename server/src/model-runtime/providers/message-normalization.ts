import type {
  ContextMessage,
  NativeToolCall,
  ProviderReasoningEnvelope,
} from '../../engine/shared/types.js';
import { imageIdentity } from '../../engine/shared/model-request/image-identity.js';
import { translateReasoningHistory } from './reasoning-history.js';
import type { ProviderModelCapabilities } from '../contracts/provider-adapter.js';
import { readModelHistoryState, REASONING_TEXT_FIELDS, type ModelHistoryState } from '../contracts/reasoning-state.js';
import {
  resolveProviderModelCapabilities,
  type ProviderModelIdentity,
} from './request-normalization.js';

export function mapProviderMessages(
  messages: ContextMessage[],
  forwardMap: Map<string, string>,
  identity: ProviderModelIdentity,
): Array<Record<string, unknown>> {
  const reasoningHistory = resolveProviderModelCapabilities(identity).reasoningHistory;
  return translateReasoningHistory(messages, identity.modelHistoryState)
    .map(message => mapProviderMessage(message, forwardMap, reasoningHistory, identity.modelHistoryState !== undefined));
}

export function createAssistantContextMessage(
  content: string,
  toolCalls?: NativeToolCall[],
  reasoningContent?: string,
  reasoningEnvelope?: ProviderReasoningEnvelope,
  modelHistoryState?: ModelHistoryState,
): ContextMessage {
  return {
    role: 'assistant', content,
    ...(modelHistoryState ? { modelHistoryState } : {}),
    ...(toolCalls?.length ? { toolCalls } : {}),
    ...(reasoningContent ? { reasoningContent } : {}),
    ...(reasoningEnvelope ? { reasoningEnvelope } : {}),
  };
}

export function extractReasoningText(message: unknown) {
  if (!message || typeof message !== 'object') return;
  const source = message as Record<string, unknown>;
  for (const field of REASONING_TEXT_FIELDS) {
    const value = source[field];
    if (typeof value === 'string' && value.length) return { field, value };
  }
}

export function extractReasoningEnvelope(message: unknown): ProviderReasoningEnvelope | undefined {
  if (!message || typeof message !== 'object') return undefined;
  const value = (message as Record<string, unknown>).reasoning_details;
  return Array.isArray(value) ? { field: 'reasoning_details', value } : undefined;
}

function mapProviderMessage(
  message: ContextMessage,
  forwardMap: Map<string, string>,
  reasoningHistory: ProviderModelCapabilities['reasoningHistory'],
  hasTargetHistory: boolean,
): Record<string, unknown> {
  if (message.role === 'tool') {
    return { role: 'tool', tool_call_id: message.toolCallId, content: message.content };
  }
  const content = message.role === 'user' && message.images?.length
    ? [
        ...(message.content ? [{ type: 'text', text: message.content }] : []),
        ...message.images.flatMap(image => [
          { type: 'text', text: imageIdentity(image) },
          { type: 'image_url', image_url: { url: image.dataUrl } },
        ]),
      ]
    : message.content;
  const mapped: Record<string, unknown> = { role: message.role, content };
  if (message.role !== 'assistant') return mapped;
  if (reasoningHistory === 'reasoning_content') {
    mapped.reasoning_content = message.reasoningContent ?? '';
  }
  if (reasoningHistory === 'reasoning' && message.reasoningContent) {
    mapped.reasoning = message.reasoningContent;
  }
  const replayObserved = reasoningHistory === 'observed' && hasTargetHistory;
  if ((reasoningHistory === 'reasoning_details' || replayObserved)
    && message.reasoningEnvelope?.field === 'reasoning_details') {
    mapped.reasoning_details = message.reasoningEnvelope.value;
  }
  if (reasoningHistory === 'observed' && message.reasoningContent) {
    const field = replayObserved ? readModelHistoryState(message.modelHistoryState)?.reasoningField : undefined;
    if (field || mapped.reasoning_details === undefined) mapped[field ?? 'reasoning_content'] = message.reasoningContent;
  }
  if (!message.toolCalls?.length) return mapped;
  mapped.content = content || null;
  mapped.tool_calls = message.toolCalls.map(toolCall => ({
    id: toolCall.id,
    type: 'function',
    function: {
      name: forwardMap.get(toolCall.name) ?? toolCall.name,
      arguments: toolCall.arguments,
    },
  }));
  return mapped;
}
