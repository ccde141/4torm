import type { MonsoonChatMessage } from './chat-preparation.js';
import type { MonsoonMessage } from '../domain/session.js';
import { MAX_MESSAGE_IMAGES } from '../../../shared/monsoon-attachments.js';

/** Select attachment references before reading image bytes. The archive stays intact. */
export function projectMonsoonAttachments<Message extends MonsoonChatMessage>(
  requestMessages: readonly Message[], storedMessages: readonly MonsoonMessage[],
  { latestUserIsCurrent = true }: { latestUserIsCurrent?: boolean } = {},
): Message[] {
  const projected = [...requestMessages];
  const newestFirst = requestMessages.map((_, index) => index).reverse();
  const latestUser = latestUserIsCurrent ? newestFirst.find(index => requestMessages[index].role === 'user'
    && requestMessages[index].origin !== 'framework') : undefined;
  const priority = latestUser === undefined ? newestFirst
    : [latestUser, ...newestFirst.filter(index => index !== latestUser)];
  const { byMessage, byGroup } = historicalImageLimits(storedMessages);
  const selected = new Set<string>();

  for (const index of priority) {
    const message = requestMessages[index];
    if (!message.images?.length) continue;
    const limits = index === latestUser ? undefined : message.messageId === undefined
      ? byGroup.get(imageGroup(message.images.map(image => image.id))) : byMessage.get(message.messageId);
    const kept = [];
    for (const image of message.images) {
      if (selected.size >= MAX_MESSAGE_IMAGES) break;
      if (selected.has(image.id) || limits && !limits.has(image.id)) continue;
      kept.push(image);
      selected.add(image.id);
    }
    if (kept.length === message.images.length) continue;
    const filtered = { ...message };
    if (kept.length) filtered.images = kept;
    else delete filtered.images;
    projected[index] = filtered;
  }
  return projected;
}

function historicalImageLimits(storedMessages: readonly MonsoonMessage[]) {
  const sourceIds = new Map<string, string[]>();
  const groupOwners = new Map<string, string | null>();
  for (const message of storedMessages) {
    if (message.role !== 'user' || !Array.isArray(message.images) || !message.images.length) continue;
    const ids = message.images.map(image => record(image) ? image.id : undefined);
    if (!ids.every((id): id is string => typeof id === 'string')) continue;
    sourceIds.set(message.id, ids);
    const group = imageGroup(ids);
    groupOwners.set(group, groupOwners.has(group) ? null : message.id);
  }

  const byMessage = new Map<string, ReadonlySet<string>>();
  const byGroup = new Map<string, ReadonlySet<string>>();
  for (const message of storedMessages) {
    if (message.role !== 'assistant' || !record(message.imageOmission)) continue;
    const { sourceMessageId, included, omitted } = message.imageOmission;
    if (typeof sourceMessageId !== 'string' || !nonnegativeCount(included)
      || !nonnegativeCount(omitted) || omitted === 0) continue;
    const ids = sourceIds.get(sourceMessageId);
    if (!ids || included >= ids.length) continue;
    const kept = new Set(ids.slice(0, included));
    byMessage.set(sourceMessageId, kept);
    const group = imageGroup(ids);
    // Older clients omit the message ID. Match only a group with one unambiguous owner.
    if (groupOwners.get(group) === sourceMessageId) byGroup.set(group, kept);
  }
  return { byMessage, byGroup };
}

function imageGroup(ids: readonly string[]): string {
  return JSON.stringify(ids);
}

function nonnegativeCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
