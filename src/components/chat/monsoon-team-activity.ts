import { teamActivityKey } from '../../engine/chat/activity-sequence';
import type { ChatMessage, TeamActivity } from '../../types';

interface TeamDispatchRecord {
  dispatch: TeamActivity;
  events: readonly TeamActivity[];
}

/** Link later receipts to the original assignment using identities carried by the runtime. */
export function projectTeamDispatches(messages: readonly ChatMessage[]): Map<string, TeamDispatchRecord> {
  const runs = new Map<string, Map<string, TeamActivity>>();
  const names = new Map<string, string>();
  for (const message of messages) {
    for (const item of message.activitySequence ?? []) {
      if (item.kind !== 'team') continue;
      const { event } = item;
      if (event.memberName) names.set(event.memberId, event.memberName);
      if (!event.runId) continue;
      const run = runs.get(event.runId) ?? new Map<string, TeamActivity>();
      runs.set(event.runId, run);
      const key = JSON.stringify([event.memberId, teamActivityKey(event)]);
      const previous = run.get(key);
      if (!previous || Date.parse(event.timestamp) < Date.parse(previous.timestamp)) run.set(key, event);
    }
  }

  const records = new Map<string, TeamDispatchRecord>();
  for (const [runId, run] of runs) {
    const anchor = [...run.values()].find(event => event.stage === 'dispatched');
    if (!anchor) continue;
    const memberName = anchor.memberName ?? names.get(anchor.memberId);
    const dispatch = memberName && !anchor.memberName ? { ...anchor, memberName } : anchor;
    const events = [...run.values()].filter(event => event.memberId === anchor.memberId).map(event =>
      event === anchor ? dispatch : event);
    records.set(runId, { dispatch, events });
  }
  return records;
}
