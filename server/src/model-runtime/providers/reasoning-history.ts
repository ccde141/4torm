import { randomUUID } from 'node:crypto';
import type { ContextMessage, ProviderReasoningEnvelope } from '../../engine/shared/types.js';
import { readModelHistoryState, type ModelHistoryState } from '../contracts/reasoning-state.js';

export type { HistoryPolicy } from '../contracts/reasoning-state.js';

/** A selection alone does nothing. A new chain exists only on a settled assistant response. */
export function selectHistoryState(messages: ContextMessage[], target: Omit<ModelHistoryState, 'chainId' | 'reasoningField'>): ModelHistoryState {
  const previous = [...messages].reverse().filter(message => message.role === 'assistant')
    .map(message => readModelHistoryState(message.modelHistoryState)).find(Boolean);
  const same = previous && previous.providerId === target.providerId && previous.model === target.model
    && previous.revision === target.revision;
  return { ...target, chainId: same ? previous.chainId : randomUUID() };
}

/** Request-only projection; original messages and signed/encrypted blocks remain intact. */
export function translateReasoningHistory(messages: ContextMessage[], target?: ModelHistoryState): ContextMessage[] {
  if (!target) return messages;
  return messages.map(message => {
    if (message.role !== 'assistant') return message;
    const owner = readModelHistoryState(message.modelHistoryState);
    if (owner && owner.providerId === target.providerId && owner.model === target.model
      && owner.revision === target.revision && owner.chainId === target.chainId) return message;
    const { reasoningContent, reasoningEnvelope, ...rest } = message;
    // Unknown legacy ownership is treated conservatively; never forge foreign provider state.
    const readable = reasoningContent?.trim() ? reasoningContent : readableEnvelopeText(reasoningEnvelope);
    return { ...rest, content: readable ? [readable, message.content].filter(Boolean).join('\n\n') : message.content };
  });
}

function readableEnvelopeText(envelope?: ProviderReasoningEnvelope): string | undefined {
  return envelope?.value.flatMap(block => {
    if (!block || typeof block !== 'object' || Array.isArray(block)) return [];
    const value = block as Record<string, unknown>;
    const readable = envelope.field === 'reasoning_details'
      ? value.type === 'reasoning.summary' ? value.summary : value.type === 'reasoning.text' ? value.text : undefined
      : value.type === 'thinking' ? value.thinking : undefined;
    return typeof readable === 'string' && readable.trim() ? [readable] : [];
  }).join('\n\n');
}
