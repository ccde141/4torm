import type { MonsoonMessage, MonsoonSession } from '../domain/session.js';
import type { PendingMonsoonRun } from './turn-journal.js';
import { hydratePendingRuns } from './journal-projection.js';

/** Materialize exactly the transcript that opening the source journal would show. */
export function projectBranchPendingHistory(source: MonsoonSession, runs: PendingMonsoonRun[]): MonsoonMessage[] {
  return hydratePendingRuns(source, runs).messages;
}
