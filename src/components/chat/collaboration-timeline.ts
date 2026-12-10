import type { ChatMessage } from '../../types';
import type {
  CollaborationActivity, CollaborationActivityParticipant,
} from '../../../server/src/engine/collaboration/activity-contract.js';

export type { CollaborationActivity };

const stages: readonly CollaborationActivity['stage'][] = ['dispatched', 'progress', 'question', 'delivery', 'failure', 'accepted'];
const actorRoles: readonly CollaborationActivityParticipant['role'][] = ['agent', 'coordinator', 'framework'];

type TimelineRow =
  | { kind: 'message'; message: ChatMessage }
  | { kind: 'collaboration'; activity: CollaborationActivity };

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function oneOf<T extends string>(items: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && items.some(item => item === value);
}

function readActor(value: unknown): CollaborationActivityParticipant | undefined {
  if (!isRecord(value)) return;
  const { feature, title, role } = value;
  if (typeof feature === 'string' && feature && typeof title === 'string' && title && oneOf(actorRoles, role)) {
    return { feature, title, role };
  }
}

function readActivity(value: unknown): CollaborationActivity | undefined {
  if (!isRecord(value)) return;
  const { id, collaborationId, timestamp, sequence, stage, receiptCount } = value;
  const source = readActor(value.source);
  const target = readActor(value.target);
  if (typeof id !== 'string' || !id || typeof collaborationId !== 'string' || !collaborationId
    || typeof timestamp !== 'string' || !Number.isFinite(Date.parse(timestamp))
    || typeof sequence !== 'number' || !Number.isSafeInteger(sequence) || sequence < 0
    || !oneOf(stages, stage) || !source || !target
    || (receiptCount !== undefined && (typeof receiptCount !== 'number' || !Number.isSafeInteger(receiptCount)
      || receiptCount < 0))) return;
  return { id, collaborationId, timestamp, sequence, stage, source, target,
    ...(typeof receiptCount === 'number' ? { receiptCount } : {}) };
}

/** Consume complete snapshots. Malformed transport frames do not erase the last good view. */
export function readCollaborationSnapshot(data: string): CollaborationActivity[] | undefined {
  let value: unknown;
  try { value = JSON.parse(data); }
  catch { return; }
  if (!isRecord(value) || !Array.isArray(value.events)) return;
  const seen = new Set<string>();
  const events: CollaborationActivity[] = [];
  for (const entry of value.events) {
    const event = readActivity(entry);
    if (!event || seen.has(event.id)) return;
    seen.add(event.id);
    events.push(event);
  }
  return events;
}

export function collaborationActivityTimeline(
  messages: readonly ChatMessage[],
  events: readonly CollaborationActivity[],
  hasOlderMessages: boolean,
): { rows: TimelineRow[]; details: ReadonlyMap<string, readonly CollaborationActivity[]> } {
  const rows: TimelineRow[] = [];
  const details = new Map<string, CollaborationActivity[]>();
  const oldest = messages[0] ? Date.parse(messages[0].timestamp) : NaN;
  const visible: CollaborationActivity[] = [];
  for (const activity of events) {
    const related = details.get(activity.collaborationId) ?? [];
    related.push(activity);
    details.set(activity.collaborationId, related);
    if (activity.stage === 'progress' || activity.stage === 'question') continue;
    if (!hasOlderMessages || !(Date.parse(activity.timestamp) < oldest)) visible.push(activity);
  }
  let nextEvent = 0;
  for (const message of messages) {
    // Assistant timestamps mark bubble creation. Keeping the bubble intact places overlapping activity after it.
    const startedAt = Date.parse(message.timestamp);
    while (nextEvent < visible.length && Date.parse(visible[nextEvent].timestamp) < startedAt) {
      rows.push({ kind: 'collaboration', activity: visible[nextEvent++] });
    }
    rows.push({ kind: 'message', message });
  }
  for (const activity of visible.slice(nextEvent)) rows.push({ kind: 'collaboration', activity });
  return { rows, details };
}
