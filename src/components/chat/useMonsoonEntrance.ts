import { useLayoutEffect, useRef, type RefObject } from 'react';

import { canAnimateChat as canAnimateMonsoon, MONSOON_MESSAGE_ARRIVAL_MS, revealChatRow } from '../common/chat-arrival';
export { canAnimateMonsoon, MONSOON_MESSAGE_ARRIVAL_MS };

function visibleRows(viewport: HTMLElement, selector: string) {
  const bounds = viewport.getBoundingClientRect();
  return Array.from(viewport.querySelectorAll<HTMLElement>(selector)).filter(row => {
    if (row.closest('[inert]')) return false;
    const rect = row.getBoundingClientRect();
    return rect.height > 0 && rect.bottom > bounds.top && rect.top < bounds.bottom;
  });
}

// Fade each painted surface in place. Fading a glass surface's ancestor isolates its backdrop.
const paintLayers = ':scope > .chat__avatar, :scope > .chat__bubble, :scope > .monsoon-recall, '
  + ':scope > .chat__message > *, :scope > .monsoon-turn__content > :not(.monsoon-turn__dispatch), '
  + ':scope > .monsoon-turn__content > .monsoon-turn__dispatch > *, :scope > .monsoon-session-item, :scope > .monsoon-session-more';

function reveal(row: HTMLElement, index: number, message: boolean,
  movementId = message ? 'monsoon-message-arrival' : 'monsoon-session-arrival') {
  return revealChatRow(row, index, message, movementId, paintLayers, '.monsoon-turn__content');
}

/** The empty assistant placeholder has no row. Follow the visible output of this run until it settles. */
export function useMonsoonReplyEntrance(viewport: RefObject<HTMLDivElement | null>,
  visibleSession: string | null, runId: string | undefined) {
  const previousSession = useRef<string | null>(null);
  useLayoutEffect(() => {
    const wasOpen = !!visibleSession && previousSession.current === visibleSession;
    previousSession.current = visibleSession;
    const transcript = viewport.current;
    if (!visibleSession || !runId || !transcript) return;
    const seen = new Set<string>();
    function visit(node: Node, animate: boolean) {
      if (!(node instanceof HTMLElement) || node.dataset.monsoonReplyRun !== runId || node.parentNode !== transcript) return;
      const key = node.dataset.executionSegment ?? node.dataset.questionId ?? node.dataset.markerId;
      if (!key) return;
      // The divider and the following assistant segment share a marker ID.
      const rowId = node.dataset.markerId ? 'marker/' + key : key;
      if (seen.has(rowId)) return;
      seen.add(rowId);
      if (!animate) return;
      for (const animation of node.getAnimations({ subtree: true })) {
        if (animation instanceof CSSAnimation && animation.animationName === 'messageIn') animation.cancel();
      }
      if (canAnimateMonsoon(node) && node.getClientRects().length) reveal(node, 0, true, 'monsoon-reply-arrival');
    }
    // On reconnect, session selection already presents the buffered rows.
    for (const row of transcript.children) visit(row, wasOpen);
    const present = (changes: MutationRecord[]) => {
      for (const change of changes) for (const node of change.addedNodes) visit(node, true);
    };
    const observer = new MutationObserver(present);
    observer.observe(transcript, { childList: true });
    return () => {
      present(observer.takeRecords());
      observer.disconnect();
    };
  }, [viewport, visibleSession, runId]);
}

export function useMonsoonEntrance(active: boolean, agentId: string | undefined,
  sessionId: string | null, hasSessions: boolean, hydrated: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const settledList = useRef<string | undefined>(undefined);
  const settledSession = useRef<string | null>(null);

  useLayoutEffect(() => {
    if (!hasSessions) { settledList.current = undefined; return; }
    if (!active || settledList.current === agentId) return;
    settledList.current = agentId;
    const list = ref.current?.querySelector<HTMLElement>('.monsoon-session-list') ?? null;
    if (!canAnimateMonsoon(list) || list.closest('[data-workspace-mount]')) return;
    const animations = visibleRows(list, '.monsoon-session-group__title, .monsoon-session-group__toggle, .monsoon-session-row')
      .flatMap((row, index) => reveal(row, index, false));
    return () => animations.forEach(animation => animation.cancel());
  }, [active, agentId, hasSessions]);

  useLayoutEffect(() => {
    if (!sessionId || !hydrated) { settledSession.current = null; return; }
    if (!active || settledSession.current === sessionId) return;
    settledSession.current = sessionId;
    const transcript = ref.current?.querySelector<HTMLElement>('.monsoon-transcript');
    if (!transcript) return;
    // History and live messages share markup. On selection only the viewport entrance owns these rows.
    for (const animation of transcript.getAnimations({ subtree: true })) {
      if (animation instanceof CSSAnimation && animation.animationName === 'messageIn') animation.cancel();
    }
    if (!canAnimateMonsoon(transcript) || transcript.closest('[data-workspace-mount]')) return;
    const animations = visibleRows(transcript, ':scope > :not(.chat__history-more, :last-child)')
      .flatMap((row, index) => reveal(row, index, true));
    return () => animations.forEach(animation => animation.cancel());
  }, [active, sessionId, hydrated]);

  return ref;
}

export function useMonsoonOutgoingEntrance(viewport: RefObject<HTMLDivElement | null>, outgoingId: RefObject<string | null>) {
  const previous = useRef<{ id: string; row: HTMLElement; started: number } | null>(null);

  useLayoutEffect(() => {
    const id = outgoingId.current;
    if (!id) { previous.current = null; return; }
    const prior = previous.current;
    if (prior?.id === id && prior.row.isConnected) return;
    const row = viewport.current?.querySelector<HTMLElement>(`[data-monsoon-human-id="${CSS.escape(id)}"]`);
    if (!row) return;
    // A pending interjection can move into the transcript while its bubble is arriving.
    const now = performance.now();
    const started = prior?.id === id ? prior.started : now;
    previous.current = { id, row, started };
    for (const animation of row.getAnimations({ subtree: true })) {
      if (animation instanceof CSSAnimation && animation.animationName === 'messageIn') animation.cancel();
    }
    if (now - started >= MONSOON_MESSAGE_ARRIVAL_MS || !canAnimateMonsoon(row) || !row.getClientRects().length) return;
    // A first send that also opens a session can already have the shared entrance.
    if (row.getAnimations().some(animation => animation.id === 'monsoon-message-arrival')) return;
    for (const animation of reveal(row, 0, true)) animation.currentTime = now - started;
  });
}
