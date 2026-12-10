import type { ComponentType, ReactNode } from 'react';
import { renderTextWithCode } from '../../engine/markdown';
import { TextLeafContext } from '../../engine/text-display/TextLeaf';

/** Retain the Monsoon API; the shared renderer now owns full-source display paging. */
export default function BoundedMessageText({ text, id, ink, tail }: {
  text: string; id: string; ink?: ComponentType<{ text: string }>; tail?: ReactNode;
}) {
  return <TextLeafContext.Provider value={ink ?? null}>
    {renderTextWithCode(text, id, tail)}
  </TextLeafContext.Provider>;
}
