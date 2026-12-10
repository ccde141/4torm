import type { SetStateAction } from 'react';

type Scope = 'public' | 'chair';
export interface ComposerDraft { text: string }
type RoomDrafts = Partial<Record<Scope, ComposerDraft>>;

let drafts = new Map<string, RoomDrafts>();
const listeners = new Set<() => void>();

export function subscribeConvectionDrafts(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function readConvectionDrafts(): ReadonlyMap<string, RoomDrafts> {
  return drafts;
}

export function setConvectionDraft(roomId: string, scope: Scope, value: SetStateAction<string>): void {
  const room = drafts.get(roomId);
  const previous = room?.[scope]?.text ?? '';
  const text = typeof value === 'function' ? value(previous) : value;
  if (text === previous) return;
  const next = { ...room };
  if (text) next[scope] = { text };
  else delete next[scope];
  if (!next.public && !next.chair) {
    clearConvectionRoomDrafts(roomId);
    return;
  }
  drafts = new Map(drafts).set(roomId, next);
  listeners.forEach(listener => listener());
}

export function clearAcceptedConvectionDraft(roomId: string, scope: Scope, submitted?: ComposerDraft): void {
  if (submitted && drafts.get(roomId)?.[scope] === submitted) setConvectionDraft(roomId, scope, '');
}

export function hasCommittedConvectionInput(snapshot: {
  publicMessages?: Array<{ speaker?: string; runId?: string }>;
  chairMessages?: Array<{ role?: string; runId?: string }>;
} | undefined, scope: Scope, runId: string | undefined): boolean {
  if (!runId) return false;
  return scope === 'public'
    ? snapshot?.publicMessages?.some(message => message.runId === runId && message.speaker === '人类') === true
    : snapshot?.chairMessages?.some(message => message.runId === runId && message.role === 'user') === true;
}

export function clearConvectionRoomDrafts(roomId: string): void {
  if (!drafts.has(roomId)) return;
  drafts = new Map(drafts);
  drafts.delete(roomId);
  listeners.forEach(listener => listener());
}
