import type { MonsoonMessage, MonsoonSession } from '../domain/session.js';
import type { PendingMonsoonRun } from './turn-journal.js';

export function hydratePendingRuns(session: MonsoonSession, runs: PendingMonsoonRun[]): { messages: MonsoonMessage[] };
