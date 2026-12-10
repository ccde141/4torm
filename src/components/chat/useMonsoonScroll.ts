import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ChatMessage } from '../../types';
import { MONSOON_MESSAGE_ARRIVAL_MS } from './useMonsoonEntrance';

const NEAR_BOTTOM_PX = 120;
interface SendPush {
  top: number;
  anchor: HTMLElement | null;
  anchorTop: number;
  frame: number | null;
}

export function useMonsoonScroll(messages: ChatMessage[], activeSessionId: string | null, hydratedSessionId: string | null, active: boolean) {
  const containerRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(true);
  const lastTopRef = useRef(0);
  const outgoingIdRef = useRef<string | null>(null);
  const push = useRef<SendPush | null>(null);
  const pageActive = useRef(active);
  const previousSession = useRef(activeSessionId);
  const [showJump, setShowJump] = useState(false);

  const cancelPush = useCallback(() => {
    if (push.current?.frame != null) cancelAnimationFrame(push.current.frame);
    push.current = null;
  }, []);
  const forgetOutgoing = useCallback((id?: string) => {
    if (id !== undefined && outgoingIdRef.current !== id) return;
    outgoingIdRef.current = null;
    cancelPush();
  }, [cancelPush]);
  const prepareOutgoing = useCallback((id: string) => {
    if (!pageActive.current || outgoingIdRef.current === id) return;
    cancelPush();
    outgoingIdRef.current = id;
    if (!containerRef.current) return;
    // A full history window evicts its oldest row on append. Keep a retained
    // row at its previous screen position rather than reusing its old scrollTop.
    const previous = endRef.current?.previousElementSibling;
    const anchor = previous instanceof HTMLElement ? previous : null;
    push.current = { top: containerRef.current.scrollTop, frame: null,
      anchor, anchorTop: anchor?.offsetTop ?? 0 };
    followRef.current = true;
    setShowJump(false);
  }, [cancelPush]);

  const isNearBottom = useCallback(() => {
    const element = containerRef.current;
    return !element || element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_BOTTOM_PX;
  }, []);
  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'auto') => {
    cancelPush();
    const element = containerRef.current;
    if (!element) return;
    element.scrollTo({ top: element.scrollHeight, behavior });
    lastTopRef.current = element.scrollTop;
    followRef.current = true;
    setShowJump(false);
  }, [cancelPush]);
  const breakFollow = useCallback(() => {
    cancelPush(); followRef.current = false; setShowJump(true);
  }, [cancelPush]);

  useEffect(() => bindScroll(containerRef.current, isNearBottom, breakFollow, () => !!push.current,
    followRef, lastTopRef, setShowJump), [isNearBottom, breakFollow, activeSessionId]);
  useLayoutEffect(() => {
    pageActive.current = active;
    if (!active) forgetOutgoing();
  }, [active, forgetOutgoing]);
  useLayoutEffect(() => {
    if (previousSession.current !== null && previousSession.current !== activeSessionId) forgetOutgoing();
    previousSession.current = activeSessionId;
    followRef.current = true;
    setShowJump(false);
  }, [activeSessionId, forgetOutgoing]);
  useLayoutEffect(() => cancelPush, [cancelPush]);
  // Anchor newly loaded history before its entrance measures rows. Keep live streaming in the passive effect.
  useLayoutEffect(() => {
    if (activeSessionId && activeSessionId === hydratedSessionId && followRef.current && !push.current) {
      scrollToBottom('instant');
    }
  }, [activeSessionId, hydratedSessionId, scrollToBottom]);

  // Start after the outgoing row has committed. One timeline follows the moving
  // bottom, including the reply placeholder or tokens appended during this push.
  useLayoutEffect(() => {
    const motion = push.current;
    const element = containerRef.current;
    if (!motion || motion.frame !== null || !element) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || !element.clientHeight) {
      scrollToBottom('instant');
      return;
    }
    const start = performance.now();
    let priorProgress = 0;
    const tick = (now: number) => {
      const time = Math.min(1, Math.max(0, (now - start) / MONSOON_MESSAGE_ARRIVAL_MS));
      const progress = 1 - (1 - time) ** 3;
      const fraction = (progress - priorProgress) / (1 - priorProgress);
      if (motion.anchor?.parentElement === element) {
        const offset = motion.anchor.offsetTop;
        motion.top += offset - motion.anchorTop;
        motion.anchorTop = offset;
      }
      const bottom = element.scrollHeight - element.clientHeight;
      motion.top = Math.max(0, Math.min(bottom, motion.top));
      motion.top += (bottom - motion.top) * fraction;
      element.scrollTop = motion.top;
      lastTopRef.current = element.scrollTop;
      if (progress === 1) push.current = null;
      else {
        priorProgress = progress;
        motion.frame = requestAnimationFrame(tick);
      }
    };
    tick(start);
  });
  useEffect(() => {
    if (followRef.current && !push.current) scrollToBottom('auto');
  }, [messages, scrollToBottom]);
  return { containerRef, endRef, outgoingIdRef, prepareOutgoing, forgetOutgoing, showJump, scrollToBottom };
}

function bindScroll(
  element: HTMLDivElement | null,
  nearBottom: () => boolean,
  breakFollow: () => void,
  isPushing: () => boolean,
  follow: React.RefObject<boolean>,
  lastTop: React.RefObject<number>,
  showJump: (value: boolean) => void,
) {
  if (!element) return;
  let interruptedPush = false;
  const readEarlier = () => {
    if (isPushing()) interruptedPush = true;
    breakFollow();
  };
  const wheel = (event: WheelEvent) => { if (event.deltaY < 0) readEarlier(); };
  const key = (event: KeyboardEvent) => {
    if (isPushing() && ['ArrowUp', 'PageUp', 'Home'].includes(event.key)) readEarlier();
  };
  const pointer = (event: PointerEvent) => {
    if (isPushing() && event.target === element && event.offsetX >= element.clientWidth) readEarlier();
  };
  let touchY = 0;
  const touchStart = (event: TouchEvent) => { touchY = event.touches[0]?.clientY ?? 0; };
  const touchMove = (event: TouchEvent) => {
    const y = event.touches[0]?.clientY ?? 0;
    if (y > touchY + 2) readEarlier();
    touchY = y;
  };
  const scroll = () => {
    if (isPushing()) return;
    const top = element.scrollTop; const near = nearBottom();
    if (top < lastTop.current - 2 && !near) follow.current = false;
    if (near && (!interruptedPush || follow.current || top > lastTop.current)) follow.current = true;
    if (follow.current) interruptedPush = false;
    showJump(!near || interruptedPush);
    lastTop.current = top;
  };
  element.addEventListener('wheel', wheel, { passive: true });
  element.addEventListener('keydown', key);
  element.addEventListener('pointerdown', pointer, { passive: true });
  element.addEventListener('touchstart', touchStart, { passive: true });
  element.addEventListener('touchmove', touchMove, { passive: true });
  element.addEventListener('scroll', scroll, { passive: true });
  return () => {
    element.removeEventListener('keydown', key); element.removeEventListener('pointerdown', pointer);
    element.removeEventListener('wheel', wheel); element.removeEventListener('touchstart', touchStart);
    element.removeEventListener('touchmove', touchMove); element.removeEventListener('scroll', scroll);
  };
}
