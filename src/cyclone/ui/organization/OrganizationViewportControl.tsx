import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import { ControlButton, useNodesInitialized, useReactFlow, useStore, useStoreApi } from '@xyflow/react';
import { useLocale } from '../../../i18n/LocaleContext';
import type { OrganizationSize } from './organization-types';
import { getOrganizationFocusViewport } from './organization-viewport';

export function OrganizationViewportControl({ active, canvasRef, manuallyMoved }: {
  active: boolean;
  canvasRef: RefObject<HTMLDivElement | null>;
  manuallyMoved: RefObject<boolean>;
}) {
  const { t } = useLocale();
  const ready = useNodesInitialized();
  const width = useStore(state => state.width);
  const height = useStore(state => state.height);
  const { viewportInitialized, getViewport, setViewport } = useReactFlow();
  const store = useStoreApi();
  const framedSize = useRef<OrganizationSize | null>(null);
  const focus = useCallback((size: OrganizationSize, duration = 0) => {
    // Internal nodes have the measured geometry before the controlled nodes receive their dimension changes.
    const viewport = getOrganizationFocusViewport([...store.getState().nodeLookup.values()], size);
    if (!viewport) return;
    void setViewport(viewport, { duration, interpolate: 'linear', ease: progress => 1 - (1 - progress) ** 3 });
  }, [setViewport, store]);

  useLayoutEffect(() => {
    if (!active) {
      framedSize.current = null;
      manuallyMoved.current = false;
      return;
    }
    const canvas = canvasRef.current;
    // React Flow gives an invisible canvas fallback dimensions. Wait for the actual box.
    if (!viewportInitialized || !canvas?.clientWidth || !canvas.clientHeight) return;
    const size = { width: canvas.clientWidth, height: canvas.clientHeight };
    const before = framedSize.current;
    if (!before) {
      if (!ready && !manuallyMoved.current) return;
      framedSize.current = size;
      if (!manuallyMoved.current) focus(size);
      return;
    }
    if (before.width === size.width && before.height === size.height) return;
    framedSize.current = size;
    const viewport = getViewport();
    // Keep the same point of the graph in the middle as the sidebars and window resize.
    void setViewport({ ...viewport, x: viewport.x + (size.width - before.width) / 2,
      y: viewport.y + (size.height - before.height) / 2 });
  }, [active, canvasRef, focus, getViewport, height, manuallyMoved, ready, setViewport, viewportInitialized, width]);

  const label = t('cyclone.org.focus');
  return <ControlButton title={label} aria-label={label} disabled={!ready}
    onClick={() => {
      const canvas = canvasRef.current;
      if (canvas) focus({ width: canvas.clientWidth, height: canvas.clientHeight },
        matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 320);
    }}>
    <svg aria-hidden="true" viewBox="0 0 16 16" strokeWidth="1.5" stroke="currentColor">
      <circle cx="8" cy="8" r="4" fill="none" />
      <path d="M8 1v3m0 8v3M1 8h3m8 0h3" />
    </svg>
  </ControlButton>;
}
