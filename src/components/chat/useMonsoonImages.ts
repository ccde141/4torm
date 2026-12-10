import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { createImageDraft, IMAGE_SELECTION_LIMIT_MESSAGE, MAX_MESSAGE_IMAGES, type ImageDraft } from '../../engine/chat/image-attachments';
import type { ImageAttachment } from '../../types';
import { useDroppedPathInput } from '../../lib/useDroppedPathInput';
import {
  DESKTOP_FILES_DROPPED, type DesktopFilesDroppedEvent, type DroppedFile,
} from '../desktop/DesktopDropLayer';
import type { useMonsoonComposerDrafts } from './useMonsoonComposerDrafts';

const isNotImage = (file: DroppedFile) => !file.type.startsWith('image/');

export function useMonsoonImages(active: boolean, composer: ReturnType<typeof useMonsoonComposerDrafts>) {
  const { draft: { images: drafts, imageError: error, requireAllImages },
    ownerKey, update, setInput } = composer;
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<ReadonlyMap<string, number>>(() => new Map());
  const setDrafts = useCallback<Dispatch<SetStateAction<ImageDraft[]>>>(change => {
    update(ownerKey, previous => {
      const images = typeof change === 'function' ? change(previous.images) : change;
      return { ...previous, images, requireAllImages: images.length > 1 && previous.requireAllImages };
    });
  }, [ownerKey, update]);
  const setRequireAllImages = (value: boolean) => {
    update(ownerKey, previous => ({ ...previous, requireAllImages: previous.images.length > 1 && value }));
  };
  const setError = useCallback((message: string) => {
    update(ownerKey, previous => ({ ...previous, imageError: message }));
  }, [ownerKey, update]);

  const addFiles = useCallback(async (files: File[]) => {
    if (!files.length || !ownerKey) return;
    const countBatch = (delta: number) => setPending(current => {
      const count = (current.get(ownerKey) ?? 0) + delta;
      const next = new Map(current);
      if (count > 0) next.set(ownerKey, count);
      else next.delete(ownerKey);
      return next;
    });
    countBatch(1);
    setError('');
    const added: ImageDraft[] = [];
    let selectionError = '';
    try {
      for (const file of files) {
        try { added.push(await createImageDraft(file, drafts.length + added.length)); }
        catch (cause) { selectionError = (cause as Error).message; break; }
      }
      update(ownerKey, previous => {
        const remaining = MAX_MESSAGE_IMAGES - previous.images.length;
        return { ...previous, images: [...previous.images, ...added.slice(0, remaining)],
          imageError: added.length > remaining ? IMAGE_SELECTION_LIMIT_MESSAGE : selectionError };
      });
    } finally { countBatch(-1); }
  }, [drafts.length, ownerKey, setError, update]);

  const reattach = useCallback((agentId: string, sessionId: string, images: ImageAttachment[]) => {
    update(ownerKey, previous => {
      const attached = new Set(previous.images.flatMap(draft => 'source' in draft ? [draft.id] : []));
      const added = images.filter(image => !attached.has(image.id));
      if (previous.images.length + added.length > MAX_MESSAGE_IMAGES) {
        return { ...previous, imageError: IMAGE_SELECTION_LIMIT_MESSAGE };
      }
      return { ...previous, images: [...previous.images, ...added.map(image => ({ ...image, key: `retained:${image.id}`,
        source: { agentId, sessionId } }))], imageError: '' };
    });
    inputRef.current?.focus();
  }, [ownerKey, update]);

  useDroppedPathInput(setInput, inputRef, active, isNotImage);
  useEffect(() => {
    if (!active) return;
    const onDrop = (event: Event) => {
      const files = (event as DesktopFilesDroppedEvent).detail.files
        .filter(file => file.type.startsWith('image/')).map(file => file.file);
      void addFiles(files);
    };
    window.addEventListener(DESKTOP_FILES_DROPPED, onDrop);
    return () => window.removeEventListener(DESKTOP_FILES_DROPPED, onDrop);
  }, [active, addFiles]);

  return { drafts, setDrafts, error, setError, inputRef, fileRef, addFiles, reattach,
    requireAllImages, setRequireAllImages, preparing: !!ownerKey && pending.has(ownerKey) };
}
