import { createContext, createElement, useContext, type ComponentType } from 'react';

/** A display region can paint its text while the renderer retains structure and source. */
export const TextLeafContext = createContext<ComponentType<{ text: string }> | null>(null);

export function TextLeaf({ text }: { text: string }) {
  const Leaf = useContext(TextLeafContext);
  return Leaf ? createElement(Leaf, { text }) : text;
}
