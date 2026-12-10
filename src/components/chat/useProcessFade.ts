import { useEffect, useRef } from 'react';

/** Follow both viewport and streaming-content size without per-token React updates. */
export function useProcessFade<Viewport extends HTMLElement = HTMLDivElement, Content extends HTMLElement = HTMLDivElement>(
  present: boolean, expanded: boolean, followLatest = false, trackEdgeDistance = false,
) {
  const viewport = useRef<Viewport>(null);
  const content = useRef<Content>(null);
  useEffect(() => {
    const element = viewport.current;
    const inner = content.current;
    if (!present || !element || !inner) return;
    let pinned = true;
    let pagePaused = false;
    let lastTop = element.scrollTop;
    const update = () => {
      const before = expanded ? 0 : Math.max(0, element.scrollTop);
      const after = expanded ? 0 : Math.max(0, element.scrollHeight - element.clientHeight - element.scrollTop);
      element.dataset.fadeTop = String(before > 1);
      element.dataset.fadeBottom = String(after > 1);
      if (trackEdgeDistance) {
        element.style.setProperty('--process-scroll-before', String(before));
        element.style.setProperty('--process-scroll-after', String(after));
      }
    };
    const onScroll = () => {
      if (element.scrollTop < lastTop - 1) pinned = false;
      if (element.scrollHeight - element.clientHeight - element.scrollTop <= 16) pinned = true;
      lastTop = element.scrollTop;
      update();
    };
    const onResize = () => {
      const paused = Boolean(inner.querySelector('[data-text-follow="paused"]'));
      if (pagePaused && !paused) pinned = true;
      pagePaused = paused;
      if (followLatest && !expanded && pinned && !paused) element.scrollTop = element.scrollHeight;
      lastTop = element.scrollTop;
      update();
    };
    const observer = new ResizeObserver(onResize);
    observer.observe(element);
    observer.observe(inner);
    const paging = new MutationObserver(onResize);
    paging.observe(inner, { attributes: true, subtree: true, attributeFilter: ['data-text-follow'] });
    element.addEventListener('scroll', onScroll, { passive: true });
    onResize();
    return () => { observer.disconnect(); paging.disconnect(); element.removeEventListener('scroll', onScroll); };
  }, [present, expanded, followLatest, trackEdgeDistance]);
  return { viewport, content };
}
