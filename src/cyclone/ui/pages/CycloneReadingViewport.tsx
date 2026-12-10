import type { CSSProperties, ReactNode } from 'react';
import { BackdropFadeEdges } from '../../../components/layout/BackdropFadeEdges';

export function CycloneReadingViewport({ children, style, insideDrawer = false }: {
  children: ReactNode; style?: CSSProperties; insideDrawer?: boolean;
}) {
  return <div className="cyclone-reading-viewport" data-local-backdrop={insideDrawer || undefined} style={style}>
    {children}
    {!insideDrawer && <BackdropFadeEdges className="cyclone-reading-edge" />}
  </div>;
}
