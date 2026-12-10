import type { ChatMessage } from '../../types';

/** Apply session deletion markers to both saved history and any recovered run. */
export function applyMessageDeletions(messages: ChatMessage[], deleted: ReadonlySet<string>): ChatMessage[] {
  if (!deleted.size) return messages;
  const existing = new Set(messages.map(message => message.id));
  return messages.flatMap(message => {
    if (deleted.has(message.id)) {
      // The reply owns the execution, but the user still owns the inputs sent during it.
      return (message.humanInputs ?? []).filter(input => !deleted.has(input.id) && !existing.has(input.id))
        .map(input => ({ id: input.id, role: 'user' as const, content: input.content,
          timestamp: input.receivedAt, agentId: message.agentId, inputHistoryState: input.state,
          ...(message.contextOmitted || input.state !== 'included' ? { contextOmitted: true } : {}) }));
    }
    const removed = message.humanInputs?.filter(input => deleted.has(input.id)) ?? [];
    if (!removed.length) return [message];
    const receipts = new Map(message.humanInputs?.map(input => [input.id, input]));
    const context = message.nativeContext;
    // Old checkpoints recorded inclusion order but did not attach an ID to each user message.
    // Walk back from the newest input, since compaction can remove the beginning of a run.
    const legacy = new Map<number, string>();
    const included = message.inputIncludedIds ?? message.humanInputs
      ?.filter(input => input.state === 'included').map(input => input.id) ?? [];
    let next = included.length - 1;
    for (let index = (context?.length ?? 0) - 1; index >= 0 && next >= 0; index--) {
      const entry = context![index];
      if (entry.role !== 'user' || entry.origin !== 'human') continue;
      const id = included[next];
      if (entry.humanInputId === id || (!entry.humanInputId && receipts.get(id)?.content === entry.content)) {
        if (!entry.humanInputId) legacy.set(index, id);
        next--;
      } else if (entry.humanInputId) {
        const known = included.lastIndexOf(entry.humanInputId, next);
        if (known >= 0) next = known - 1;
      } else break;
    }
    return [{ ...message, humanInputs: message.humanInputs?.filter(input => !deleted.has(input.id)),
      nativeContext: context?.filter((entry, index) => !deleted.has(entry.humanInputId ?? legacy.get(index) ?? '')),
      inputIncludedIds: message.inputIncludedIds?.filter(id => !deleted.has(id)),
      inputSkipped: removeSkippedInputNotices(message, deleted) }];
  });
}

/** Legacy notices have no input identity and cannot be reassigned after a deletion. */
export function removeSkippedInputNotices(message: ChatMessage, removed: ReadonlySet<string>): ChatMessage['inputSkipped'] {
  return message.inputSkipped?.filter(entry => typeof entry !== 'string' && !removed.has(entry.inputId));
}
