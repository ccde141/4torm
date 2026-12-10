import { useLayoutEffect, type RefObject } from 'react';
import { canAnimateChat, isAppendedMarkdownBlock, revealChatRow, revealChatStreamPart } from '../../../components/common/chat-arrival';
import './cyclone-message-motion.css';

const ROW = '[data-cyclone-message]';
const PART = '.reasoning-block, .reasoning-block__segment, .cyclone-reading-worklog, .cyclone-reading-turn__answer, '
  + '.cyclone-seat-turn__questions, .cyclone-reading-worklog__content > *, .cyclone-tool-activity__body > *, .cyclone-stream-phase, '
  + '[data-tool-result], .tool-result-images';
const LAYERS = ':scope > .chat__avatar, :scope > .chat__bubble, :scope > .cyclone-reading-turn__content > *';
const RAIL = '.cyclone-reading-turn__content';

/** One entrance per logical message. Live rows can be replaced with their stored projection. */
export function useCycloneMessageEntrance(viewport: RefObject<HTMLElement | null>, scopeId: string | null) {
  useLayoutEffect(() => {
    const list = viewport.current;
    if (!list || !scopeId) return;
    const seen = new Set<string>();
    const animations = new Set<Animation>();
    const canEnter = (element: HTMLElement) => !document.hidden && canAnimateChat(element)
      && !element.closest('[inert], [data-workspace-mount]') && !!element.getClientRects().length;
    const track = (animation: Animation) => {
      animations.add(animation);
      const release = () => animations.delete(animation);
      animation.onfinish = release;
      animation.oncancel = release;
    };
    function visitRow(row: HTMLElement, bounds: DOMRect) {
      const key = row.dataset.cycloneMessage;
      if (!key || seen.has(key)) return;
      seen.add(key);
      if (!canEnter(row)) return;
      const rect = row.getBoundingClientRect();
      if (rect.height <= 0 || rect.bottom <= bounds.top || rect.top >= bounds.bottom) return;
      revealChatRow(row, 0, true, 'cyclone-message-arrival', LAYERS, RAIL).forEach(track);
    }
    // The pane dissolve presents the existing transcript, including a buffered run on return.
    for (const row of list.querySelectorAll<HTMLElement>(ROW)) seen.add(row.dataset.cycloneMessage!);
    const observer = new MutationObserver(records => {
      let bounds: DOMRect | undefined;
      const replaced = new Set(records.filter(record => record.removedNodes.length).map(record => record.target));
      const ended = new Set(records.filter(record => record.attributeName === 'data-cyclone-streaming'
        && record.oldValue !== null).map(record => record.target));
      const newlyPresented = new Set<HTMLElement>();
      const parts = new Set<HTMLElement>();
      const present = (row: HTMLElement) => {
        newlyPresented.add(row);
        visitRow(row, bounds ??= list.getBoundingClientRect());
      };
      for (const record of records) {
        const parent = record.target;
        if (!(parent instanceof HTMLElement)) continue;
        if (record.type === 'attributes') {
          // Acknowledging an optimistic input can give the same DOM row its persistent ID.
          if (record.attributeName === 'data-cyclone-message' && parent.dataset.cycloneMessage) {
            seen.add(parent.dataset.cycloneMessage);
          }
          if (record.attributeName === 'data-tool-result' && parent.hasAttribute('data-tool-result')) parts.add(parent);
          continue;
        }
        for (const node of record.addedNodes) {
          if (!(node instanceof HTMLElement) || !list.contains(node)) continue;
          if (node.matches(ROW)) present(node);
          else if (node.matches(PART) || isAppendedMarkdownBlock(parent, node, replaced)) parts.add(node);
          else if (!node.closest(ROW)) node.querySelectorAll<HTMLElement>(ROW).forEach(present);
        }
      }
      for (const part of parts) {
        const row = part.closest<HTMLElement>(ROW);
        if (!row || newlyPresented.has(row) || (!row.hasAttribute('data-cyclone-streaming') && !ended.has(row))
          || !list.contains(part) || !canEnter(part)) continue;
        let ancestor = part.parentElement;
        while (ancestor && ancestor !== row && !parts.has(ancestor)) ancestor = ancestor.parentElement;
        if (ancestor !== row) continue;
        // Tool rows nest another glass bubble. Fade its painted surface to keep its backdrop.
        track(revealChatStreamPart(part.querySelector<HTMLElement>(':scope > .chat__bubble') ?? part, 'cyclone-stream-part'));
      }
    });
    observer.observe(list, { childList: true, subtree: true, attributeOldValue: true,
      attributeFilter: ['data-cyclone-message', 'data-cyclone-streaming', 'data-tool-result'] });
    return () => {
      observer.disconnect();
      animations.forEach(animation => animation.cancel());
    };
  }, [viewport, scopeId]);
}
