import { createContext, useContext, useRef, type RefObject } from 'react';
import { useBackdropEdgeMirrors } from './useBackdropEdgeMirrors';

export const BackdropSourceContext = createContext<RefObject<HTMLDivElement | null> | null>(null);

export function BackdropFadeEdges({ className = 'monsoon-reading-edge' }: { className?: string }) {
  const source = useContext(BackdropSourceContext);
  const top = useRef<HTMLCanvasElement>(null);
  const bottom = useRef<HTMLCanvasElement>(null);
  useBackdropEdgeMirrors(source, top, bottom);

  if (!source) return null;
  return <>
    <div className={`${className} ${className}--top`} aria-hidden="true"><canvas ref={top} /></div>
    <div className={`${className} ${className}--bottom`} aria-hidden="true"><canvas ref={bottom} /></div>
  </>;
}
