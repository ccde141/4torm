import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { ImageDraft } from '../../engine/chat/image-attachments';
import { readComposerDraftRows, writeComposerDraftRows } from '../../lib/composer-draft-storage';
import { sessionUsageKey } from './session-list-state';

interface ComposerDraft {
  text: string;
  textEdit?: symbol;
  images: ImageDraft[];
  requireAllImages: boolean;
  imageError: string;
}

const emptyDraft: ComposerDraft = { text: '', images: [], requireAllImages: false, imageError: '' };
const storageKey = '4torm:monsoon:composer-drafts';

export function monsoonDraftKey(agentId: string, sessionId: string | null): string {
  return sessionUsageKey({ agentId, id: sessionId ?? '' });
}

export function useMonsoonComposerDrafts(agentId?: string, sessionId: string | null = null) {
  const ownerKey = agentId ? monsoonDraftKey(agentId, sessionId) : undefined;
  const [drafts, setDrafts] = useState<ReadonlyMap<string, ComposerDraft>>(() => {
    const restored = new Map<string, ComposerDraft>();
    for (const [key, text] of readComposerDraftRows(storageKey)) {
      if (key && text) restored.set(key, { ...emptyDraft, text });
    }
    return restored;
  });
  const persistedDrafts = useRef(drafts);
  useEffect(() => {
    if (persistedDrafts.current === drafts) return;
    persistedDrafts.current = drafts;
    const rows: string[][] = [];
    for (const [key, draft] of drafts) if (draft.text) rows.push([key, draft.text]);
    writeComposerDraftRows(storageKey, rows);
  }, [drafts]);
  const discarded = useRef(new Set<string>());

  const update = useCallback((key: string | undefined, change: (previous: ComposerDraft) => ComposerDraft) => {
    if (!key || discarded.current.has(key)) return;
    setDrafts(current => {
      const previous = current.get(key) ?? emptyDraft;
      const next = change(previous);
      if (next.text === previous.text && next.images === previous.images
        && next.requireAllImages === previous.requireAllImages && next.imageError === previous.imageError) return current;
      const result = new Map(current);
      if (next.text || next.images.length || next.imageError) result.set(key, next);
      else result.delete(key);
      return result;
    });
  }, []);

  const setInput = useCallback<Dispatch<SetStateAction<string>>>(value => update(ownerKey, draft => {
    const text = typeof value === 'function' ? value(draft.text) : value;
    return text === draft.text ? draft : { ...draft, text, textEdit: Symbol() };
  }), [ownerKey, update]);

  const move = useCallback((from: string, to: string) => {
    setDrafts(current => {
      const draft = current.get(from);
      if (from === to || !draft || current.has(to)) return current;
      const next = new Map(current);
      next.delete(from);
      next.set(to, draft);
      return next;
    });
  }, []);

  const discard = useCallback((key: string) => {
    discarded.current.add(key);
    setDrafts(current => {
      if (!current.has(key)) return current;
      const result = new Map(current);
      result.delete(key);
      return result;
    });
  }, []);
  const clearSubmitted = (key: string | undefined, submitted: ComposerDraft) => {
    const images = new Set(submitted.images.map(image => image.key));
    update(key, draft => {
      const remaining = images.size ? draft.images.filter(image => !images.has(image.key)) : draft.images;
      const sameTextEdit = draft.textEdit === submitted.textEdit;
      return { ...draft, text: sameTextEdit ? '' : draft.text, images: remaining,
        requireAllImages: remaining.length > 1 && draft.requireAllImages,
        imageError: sameTextEdit && draft.images === submitted.images ? '' : draft.imageError };
    });
  };
  const hasDraft = (agent: string, session?: string | null): boolean => {
    const hasContent = (draft?: ComposerDraft) => !!(draft?.text.trim() || draft?.images.length);
    if (session !== undefined) return hasContent(drafts.get(monsoonDraftKey(agent, session)));
    const prefix = monsoonDraftKey(agent, null);
    return [...drafts].some(([key, draft]) => key.startsWith(prefix) && hasContent(draft));
  };

  return { ownerKey, draft: (ownerKey ? drafts.get(ownerKey) : undefined) ?? emptyDraft,
    setInput, update, move, discard, hasDraft, clearSubmitted };
}
