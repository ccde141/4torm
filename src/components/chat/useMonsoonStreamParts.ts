import { useLayoutEffect, useRef } from 'react';
import type { ChatMessage } from '../../types';
import { canAnimateChat, isAppendedMarkdownBlock, revealChatStreamPart } from '../common/chat-arrival';

const panels = '.reasoning-block, .monsoon-turn__answer, .monsoon-turn__prose, .monsoon-turn__worklog, '
  + '.monsoon-collaboration, .monsoon-turn__phase, .monsoon-image-omission';

function revealParts(root: HTMLElement, records: MutationRecord[]) {
  const parts = new Set<HTMLElement>();
  // A parser may reclassify the last paragraph into a heading, list or table mid-token.
  const replaced = new Set(records.filter(record => record.removedNodes.length).map(record => record.target));
  for (const record of records) {
    const parent = record.target;
    if (!(parent instanceof HTMLElement)) continue;
    if (record.attributeName === 'data-tool-result' && parent.hasAttribute('data-tool-result')) parts.add(parent);
    if (record.attributeName === 'data-stage') {
      const stage = parent.querySelector<HTMLElement>('.monsoon-collaboration__stage');
      if (stage) parts.add(stage);
    }
    if (parent.matches('.tool-activity-group__summary') && Array.from(record.removedNodes)
      .some(node => node instanceof Element && node.matches('.thinking-card__tool-spinner'))) {
      const status = parent.querySelector<HTMLElement>('.tool-activity-group__state');
      if (status) parts.add(status);
    }
    for (const element of record.addedNodes) {
      if (!(element instanceof HTMLElement)) continue;
      if (parent === root && element.matches('.monsoon-turn__dispatch')) {
        if (element.firstElementChild instanceof HTMLElement) parts.add(element.firstElementChild);
      } else if ((parent === root && element.matches(panels))
        || element.matches('.reasoning-block__segment, [data-tool-result], .tool-result-images')
        || (parent.matches('.monsoon-turn__worklog-content') && element.matches('.monsoon-collaboration'))) {
        parts.add(element);
      } else if (element.matches('.monsoon-turn__tools') || parent.matches('.monsoon-turn__tools, .tool-activity-group__body')) {
        const tools = element.matches('.monsoon-turn__tools') ? element.children : [element];
        for (const tool of tools) {
          if (tool instanceof HTMLElement && !tool.matches('.worklog-pager')) {
            parts.add(tool.querySelector<HTMLElement>(':scope > .chat__bubble') ?? tool);
          }
        }
      } else if (isAppendedMarkdownBlock(parent, element, replaced)) {
        parts.add(element);
      }
    }
  }
  if (!parts.size) return;
  const animate = canAnimateChat(root) && root.getClientRects().length > 0;
  for (const part of parts) {
    if (!root.contains(part) || part.closest('[inert]')) continue;
    let ancestor = part.parentElement;
    while (ancestor && ancestor !== root && !parts.has(ancestor)) ancestor = ancestor.parentElement;
    if (ancestor !== root) continue;
    const toolRow = part.closest<HTMLElement>('.chat__message--tool');
    for (const animation of (toolRow ?? part).getAnimations({ subtree: true })) {
      if (animation instanceof CSSAnimation && animation.animationName === 'messageIn') animation.cancel();
    }
    if (animate) revealChatStreamPart(part, 'monsoon-stream-part');
  }
}

/** Only consume additions in a stream commit. User folds, paging and the initial DOM are already presented. */
export function useMonsoonStreamParts(message: ChatMessage, streaming: boolean, segmentId?: string) {
  const content = useRef<HTMLDivElement>(null);
  const observer = useRef<MutationObserver | null>(null);
  useLayoutEffect(() => {
    if (content.current && observer.current) revealParts(content.current, observer.current.takeRecords());
  }, [message]);
  useLayoutEffect(() => {
    const root = content.current;
    if (!streaming || !segmentId || !root) return;
    // The layout effect above takes the React commit synchronously. Discard intervening UI-only mutations.
    const watcher = new MutationObserver(() => {});
    watcher.observe(root, { subtree: true, childList: true,
      attributes: true, attributeFilter: ['data-stage', 'data-tool-result'] });
    observer.current = watcher;
    return () => {
      // React can commit the final text and clear streaming in the very same update.
      revealParts(root, watcher.takeRecords());
      watcher.disconnect();
      observer.current = null;
    };
  }, [streaming, segmentId]);
  return content;
}
