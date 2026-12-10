function activeModal() {
  return document.activeElement?.closest(':modal') ?? [...document.querySelectorAll(':modal')].at(-1);
}

/** Chromium briefly hit-tests to <html> while it captures the document. Recover
 * a real pointer click only if the same navigation control still occupies its point. */
export function preserveTransitionNavigation(transition: ViewTransition, isCurrent: () => boolean, controls: string) {
  const navigation = '.sidebar__nav-item,' + controls;
  let sequence = 0;
  const controller = new AbortController();
  document.addEventListener('click', async event => {
    const intent = ++sequence;
    if (!event.isTrusted || event.target !== document.documentElement || event.detail === 0 || event.button !== 0) return;
    const { clientX: x, clientY: y } = event;
    const modal = activeModal();
    const candidates = [...(modal ?? document).querySelectorAll<HTMLButtonElement>(navigation)].filter(button => {
      const r = button.getBoundingClientRect();
      return !button.disabled && x >= r.left && x < r.right && y >= r.top && y < r.bottom;
    });
    if (!candidates.length) return;
    await transition.ready.catch(() => {});
    requestAnimationFrame(() => {
      if (!isCurrent() || intent !== sequence || modal !== activeModal()) return;
      const button = document.elementFromPoint(x, y)?.closest<HTMLButtonElement>(navigation);
      if (button && candidates.includes(button) && !button.disabled) {
        button.focus({ preventScroll: true });
        button.click();
      }
    });
  }, { capture: true, signal: controller.signal });
  return () => controller.abort();
}
