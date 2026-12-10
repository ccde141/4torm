import './workspace-local-motion.css';

/**
 * The route owns initial presentation, including lists populated after the dissolve.
 * Hand local motion back before the first interaction, or when this route is left.
 */
export function settleWorkspaceMounts(panel: HTMLElement): () => void {
  panel.dataset.workspaceMount = '';
  const lifetime = new AbortController();
  function release() {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    // Restoring a CSS animation-name creates a new animation, even on old DOM.
    // Settle exactly those recreated effects before the interaction mounts new content.
    const previous = new Set(panel.getAnimations({ subtree: true }));
    delete panel.dataset.workspaceMount;
    for (const motion of panel.getAnimations({ subtree: true })) {
      if (motion instanceof CSSAnimation && !previous.has(motion)
        && motion.effect?.getComputedTiming().endTime !== Infinity) motion.finish();
    }
  }
  const options = { capture: true, signal: lifetime.signal };
  panel.addEventListener('pointerdown', release, options);
  panel.addEventListener('keydown', release, options);
  panel.addEventListener('click', release, options);
  return release;
}
