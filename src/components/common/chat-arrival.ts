const SPRING = 'cubic-bezier(.34, 1.56, .64, 1)';
const SETTLE = 'cubic-bezier(.22, 1, .36, 1)';
export const MONSOON_MESSAGE_ARRIVAL_MS = 480;

export function canAnimateChat(root: HTMLElement | null): root is HTMLElement {
  return !!root && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    && !(CSS.supports('selector(:active-view-transition-type(workspace-switch))')
      && document.documentElement.matches(':active-view-transition-type(workspace-switch)'));
}

export function revealChatRow(row: HTMLElement, index: number, message: boolean,
  movementId: string, paintLayers: string, railSelector: string) {
  const timing: KeyframeAnimationOptions = { duration: message ? MONSOON_MESSAGE_ARRIVAL_MS : 400,
    delay: message ? Math.min(index, 3) * 72 : Math.min(index, 4) * 36,
    easing: message ? SPRING : SETTLE, fill: 'backwards' };
  const origin = row.matches('.monsoon-recall-turn, .chat__message--user, [data-chat-arrival-origin="right"]')
    ? 'right top' : 'left top';
  const movement = row.animate([
    { translate: message ? '0 14px' : '0 -8px', scale: message ? '.96' : '1', transformOrigin: origin },
    { translate: 'none', scale: 'none', transformOrigin: origin },
  ], { ...timing, id: movementId });
  const layers = Array.from(row.querySelectorAll<HTMLElement>(paintLayers));
  const fade = { ...timing, id: 'monsoon-arrival-opacity' };
  const keyframes = [{ opacity: 0 }, {}];
  const animations = [movement, ...(layers.length ? layers : [row]).map(layer => layer.animate(keyframes, fade))];
  const rail = railSelector === ':scope' ? row : row.querySelector(railSelector);
  if (rail) {
    for (const pseudoElement of ['::before', '::after']) {
      animations.push(rail.animate(keyframes, { ...fade, pseudoElement }));
    }
  }
  return animations;
}

export function isAppendedMarkdownBlock(parent: HTMLElement, element: HTMLElement, replaced: Set<Node>) {
  return !!element.previousElementSibling && !replaced.has(parent)
    && (parent.matches('.md-rendered') || !!(element.matches('li, tr') && parent.closest('.md-rendered')));
}

export function revealChatStreamPart(part: HTMLElement, id: string) {
  return part.animate([{ opacity: .16, translate: '0 6px' }, {}], {
    id, duration: 300, easing: SETTLE,
  });
}
