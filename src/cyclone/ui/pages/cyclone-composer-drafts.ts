import { useCallback, useSyncExternalStore } from 'react';
import { readComposerDraftRows, writeComposerDraftRows } from '../../../lib/composer-draft-storage';

export type CycloneDraftTarget = 'supervisor' | `seat:${string}` | `room:${string}` | `chair:${string}`;
type DraftEdit = string | ((text: string) => string);

interface DraftEntry { readonly text: string }
export interface CycloneDraftSubmission {
  readonly draft?: DraftEntry;
  accept(): void;
  reject?(): void;
}

const storageKey = '4torm:cyclone:composer-drafts';

function isDraftTarget(value: string | undefined): value is CycloneDraftTarget {
  return value === 'supervisor' || (typeof value === 'string' && /^(seat|room|chair):./.test(value));
}

/** Unsent composer text is stored per window, separately from admitted and queued messages. */
export function createCycloneComposerDrafts() {
  const workshops = new Map<string, Map<CycloneDraftTarget, DraftEntry>>();
  for (const [workshopId, target, text] of readComposerDraftRows(storageKey)) {
    if (!workshopId || !isDraftTarget(target) || !text) continue;
    const entries = workshops.get(workshopId) ?? new Map<CycloneDraftTarget, DraftEntry>();
    entries.set(target, { text });
    workshops.set(workshopId, entries);
  }
  const removedWorkshops = new Set<string>();
  const removedTargets = new Map<string, Set<CycloneDraftTarget>>();
  const listeners = new Set<() => void>();
  let revision = 0;
  const get = (workshopId: string, target: CycloneDraftTarget) => workshops.get(workshopId)?.get(target);
  const has = (workshopId: string, target: CycloneDraftTarget) => Boolean(get(workshopId, target)?.text.trim());
  const hasWorkshop = (workshopId: string) => [...(workshops.get(workshopId)?.values() ?? [])]
    .some(entry => Boolean(entry.text.trim()));
  const notify = (markerChanged: boolean) => {
    const rows: string[][] = [];
    for (const [workshopId, drafts] of workshops) {
      for (const [target, { text }] of drafts) rows.push([workshopId, target, text]);
    }
    writeComposerDraftRows(storageKey, rows);
    if (markerChanged) revision++;
    listeners.forEach(listener => listener());
  };

  const removed = (workshopId: string, target: CycloneDraftTarget) =>
    removedWorkshops.has(workshopId) || removedTargets.get(workshopId)?.has(target);

  function set(workshopId: string, target: CycloneDraftTarget, edit: DraftEdit) {
    if (removed(workshopId, target)) return;
    const previous = get(workshopId, target)?.text ?? '';
    const text = typeof edit === 'function' ? edit(previous) : edit;
    if (text === previous) return;
    if (text) {
      let entries = workshops.get(workshopId);
      if (!entries) {
        entries = new Map();
        workshops.set(workshopId, entries);
      }
      entries.set(target, { text });
    } else {
      const entries = workshops.get(workshopId);
      entries?.delete(target);
      if (!entries?.size) workshops.delete(workshopId);
    }
    notify(Boolean(previous.trim()) !== Boolean(text.trim()));
  }

  function recover(workshopId: string, target: CycloneDraftTarget, text: string,
    takeRemaining: (() => string[]) | undefined, submitted?: DraftEntry) {
    if (removed(workshopId, target)) return;
    const remaining = takeRemaining?.() ?? [];
    const latest = get(workshopId, target);
    const newer = submitted && latest === submitted ? '' : latest?.text ?? '';
    set(workshopId, target, [text, ...remaining, newer].filter(item => item.trim()).join('\n'));
  }

  return {
    get, has, hasWorkshop, set,
    hasRoom: (workshopId: string, roomId: string) => has(workshopId, `room:${roomId}`)
      || has(workshopId, `chair:${roomId}`),
    markerVersion: () => revision,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    clearWorkshop(workshopId: string) {
      const hadMarker = hasWorkshop(workshopId);
      removedWorkshops.add(workshopId);
      removedTargets.delete(workshopId);
      if (workshops.delete(workshopId)) notify(hadMarker);
    },
    discard(workshopId: string, target: CycloneDraftTarget) {
      set(workshopId, target, '');
      const targets = removedTargets.get(workshopId) ?? new Set<CycloneDraftTarget>();
      targets.add(target);
      removedTargets.set(workshopId, targets);
    },
    submit(workshopId: string, target: CycloneDraftTarget, draft: DraftEntry,
      takeRemaining?: () => string[]): CycloneDraftSubmission {
      let settled = false;
      return {
        draft,
        accept() {
          if (settled) return;
          settled = true;
          if (get(workshopId, target) === draft) set(workshopId, target, '');
        },
        reject() {
          if (settled) return;
          settled = true;
          recover(workshopId, target, draft.text, takeRemaining, draft);
        },
      };
    },
    submitQueued(workshopId: string, target: CycloneDraftTarget, text: string,
      takeRemaining: () => string[]): CycloneDraftSubmission {
      let settled = false;
      return {
        accept() { settled = true; },
        reject() {
          if (settled) return;
          settled = true;
          recover(workshopId, target, text, takeRemaining);
        },
      };
    },
  };
}

export type CycloneComposerDrafts = ReturnType<typeof createCycloneComposerDrafts>;

export function useCycloneComposerDraft(drafts: CycloneComposerDrafts, workshopId: string, target: CycloneDraftTarget) {
  const snapshot = useCallback(() => drafts.get(workshopId, target), [drafts, workshopId, target]);
  const draft = useSyncExternalStore(drafts.subscribe, snapshot, snapshot);
  const setInput = useCallback((edit: DraftEdit) => drafts.set(workshopId, target, edit), [drafts, workshopId, target]);
  return { draft, input: draft?.text ?? '', setInput };
}
