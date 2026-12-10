import type { MonsoonMessage, MonsoonSession } from './session.js';

function material(message: MonsoonMessage): string {
  return JSON.stringify([message.role, message.content, message.type, message.contextOmitted,
    message.toolSteps, message.nativeContext, message.images, message.contextCheckpoint]);
}

/** Appending new turns and completing a live reply preserve earlier source identity. Editing old facts does not. */
export function historyRevision(current: MonsoonSession, incoming: MonsoonSession): number {
  const next = new Map(incoming.messages.map(message => [message.id, message]));
  const deletions = new Set((incoming.deletedMessageIds ?? []).filter(id => !(current.deletedMessageIds ?? []).includes(id)));
  const changed = current.messages.some(message => {
    if (deletions.has(message.id) || referencesInput(message, deletions)) return true;
    const replacement = next.get(message.id);
    if (!replacement) return true;
    if (message.role === 'assistant' && message.runCommitted === false) return false;
    return material(message) !== material(replacement);
  });
  return (current.historyRevision ?? 0) + Number(changed);
}

/** A tombstone for an unabsorbed journal does not change the saved model history. */
function referencesInput(message: MonsoonMessage, deleted: ReadonlySet<string>): boolean {
  if (!deleted.size) return false;
  const references = (value: unknown) => typeof value === 'string' && deleted.has(value);
  const checkpoint = record(message.contextCheckpoint);
  return references(message.inputRunId) || references(record(message.execution)?.assistantId)
    || (Array.isArray(message.humanInputs) && message.humanInputs.some(input => references(record(input)?.id)))
    || [message.nativeContext, checkpoint?.messages].some(context => Array.isArray(context)
      && context.some(item => references(record(item)?.humanInputId)));
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}
