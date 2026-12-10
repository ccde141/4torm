import { useLayoutEffect, type RefObject } from 'react';
import { canAnimateChat, isAppendedMarkdownBlock, revealChatRow, revealChatStreamPart } from '../../../components/common/chat-arrival';

const ROW = '[data-tw-message]';
const PART = '[data-tw-stream-part]';
const ADDED_PART = `${PART}, .tool-result-images`;
const PAINT = ':scope > .tw-chat-avatar, :scope > .tw-chat-bubble, :scope > .tw-node-conversation__turn > *, '
  + ':scope > .tw-meeting-msg__speaker, :scope > .tw-meeting-msg__content, :scope > .tw-meeting-msg__no-reply, '
  + ':scope > .tw-meeting-think, :scope > .tw-meeting-tool';

export type TradewindMessageMotion = {
  'data-tw-message'?: string;
  'data-tw-streaming'?: true;
  'data-tw-stream-part'?: string;
};

function collect(element: HTMLElement, selector: string, destination: Set<HTMLElement>) {
  if (element.matches(selector)) destination.add(element);
  element.querySelectorAll<HTMLElement>(selector).forEach(match => destination.add(match));
}

/** Animate visible live DOM changes. A new transcript baseline primes identities without replay. */
export function useTradewindMessageEntrance(viewport: RefObject<HTMLElement | null>, active: boolean, baseline: number) {
  useLayoutEffect(() => {
    const list = viewport.current;
    if (!active || !list || typeof MutationObserver === 'undefined') return;
    const seen = new Map<string, Set<string>>();
    const animations = new Set<Animation>();
    const canEnter = (element: HTMLElement) => !document.hidden && canAnimateChat(element)
      && !element.closest('[inert], [data-workspace-mount]') && !!element.getClientRects().length;
    const track = (animation: Animation) => {
      animations.add(animation);
      const release = () => animations.delete(animation);
      animation.onfinish = release;
      animation.oncancel = release;
    };
    const remember = (row: HTMLElement) => {
      const parts = new Set(Array.from(row.querySelectorAll<HTMLElement>(PART), part => part.dataset.twStreamPart!));
      seen.set(row.dataset.twMessage!, parts);
    };
    list.querySelectorAll<HTMLElement>(ROW).forEach(remember);

    const observer = new MutationObserver(records => {
      const rows = new Set<HTMLElement>();
      const parts = new Set<HTMLElement>();
      const closingRows = new Set<Node>();
      const replaced = new Set(records.filter(record => record.removedNodes.length > 0).map(record => record.target));
      for (const record of records) {
        const target = record.target;
        if (!(target instanceof HTMLElement) || !list.contains(target)) continue;
        if (record.type === 'attributes') {
          if (record.attributeName === 'data-tw-message' && target.dataset.twMessage) {
            if (record.oldValue === null) rows.add(target); else remember(target);
          }
          if (record.attributeName === 'data-tw-stream-part' && target.hasAttribute('data-tw-stream-part')) parts.add(target);
          if (record.attributeName === 'data-tw-streaming' && record.oldValue !== null) closingRows.add(target);
          continue;
        }
        for (const node of record.addedNodes) {
          if (!(node instanceof HTMLElement) || !list.contains(node)) continue;
          collect(node, ROW, rows);
          collect(node, ADDED_PART, parts);
          if (isAppendedMarkdownBlock(target, node, replaced)) parts.add(node);
        }
      }

      const arriving = new Set<HTMLElement>();
      for (const row of rows) {
        if (!row.dataset.twMessage || seen.has(row.dataset.twMessage)) continue;
        remember(row);
        arriving.add(row);
        if (!canEnter(row)) continue;
        const rail = row.matches('.tw-meeting-msg') ? ':scope' : '.tw-node-conversation__turn';
        revealChatRow(row, 0, true, 'tradewind-message-arrival', PAINT, rail).forEach(track);
      }

      const additions = new Set<HTMLElement>();
      for (const part of parts) {
        const row = part.closest<HTMLElement>(ROW);
        if (!row?.dataset.twMessage || arriving.has(row)) continue;
        const prior = seen.get(row.dataset.twMessage);
        const key = part.dataset.twStreamPart;
        if (!prior || (key && prior.has(key))) continue;
        if (key) prior.add(key);
        if ((row.hasAttribute('data-tw-streaming') || closingRows.has(row)) && canEnter(part)) additions.add(part);
      }
      for (const part of additions) {
        let ancestor = part.parentElement;
        while (ancestor && !ancestor.matches(ROW) && !additions.has(ancestor)) ancestor = ancestor.parentElement;
        if (!ancestor?.matches(ROW)) continue;
        const paint = part.querySelector<HTMLElement>(':scope > .tw-chat-bubble') ?? part;
        track(revealChatStreamPart(paint, 'tradewind-stream-part'));
      }
    });
    observer.observe(list, { childList: true, subtree: true, attributeOldValue: true,
      attributeFilter: ['data-tw-message', 'data-tw-streaming', 'data-tw-stream-part'] });
    return () => {
      observer.disconnect();
      animations.forEach(animation => animation.cancel());
    };
  }, [viewport, active, baseline]);
}
