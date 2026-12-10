import { useCallback, useEffect, useId, useRef } from 'react';
import { flushSync } from 'react-dom';
import { visibleDepartureLabels } from './workspace-departure';
import { preserveTransitionNavigation } from './transition-navigation';

interface PanelDissolveOptions {
  name: string;
  captions: string;
  navigation: string;
}

/** Commit between snapshots and resolve when the update is visible to React. */
export function usePanelDissolve<T extends HTMLElement>({ name, captions, navigation }: PanelDissolveOptions) {
  const panelRef = useRef<T>(null);
  const current = useRef<ViewTransition | null>(null);
  const revision = useRef(0);
  const id = useId();
  useEffect(() => () => {
    ++revision.current;
    current.current?.skipTransition();
  }, []);

  const switchPanel = useCallback((commit: () => void, samePanel = false) => {
    // Reselecting the visible destination can leave its already committed arrival running.
    if (samePanel && current.current?.types.has(`${name}-arrival`)) {
      commit();
      return Promise.resolve();
    }
    const version = ++revision.current;
    current.current?.skipTransition();
    const panel = panelRef.current;
    if (samePanel || !panel || !panel.getClientRects().length || !document.startViewTransition
        || !CSS.supports(`selector(:active-view-transition-type(${name}))`)
        || matchMedia('(prefers-reduced-motion: reduce)').matches
        || document.documentElement.matches(':active-view-transition-type(workspace-switch)')
        || panel.closest('.page-panel--dissolve')) {
      commit();
      return Promise.resolve();
    }
    const old = panel.getBoundingClientRect();
    const labels = visibleDepartureLabels(panel, old, captions);
    const tag = `${id}/${version}`;
    const departure = `data-${name}-departure`;
    const arrival = `data-${name}-arrival`;
    for (const label of labels) label.setAttribute(departure, tag);
    const releaseLabels = () => {
      for (const label of labels) if (label.getAttribute(departure) === tag) label.removeAttribute(departure);
    };
    let incoming: T | null = null;
    const transition = document.startViewTransition({
      types: [name],
      update() {
        releaseLabels();
        if (version !== revision.current || !panel.isConnected) return;
        transition.types.add(`${name}-arrival`);
        flushSync(commit);
        incoming = panelRef.current;
        if (!incoming) return;
        const rect = incoming.getBoundingClientRect();
        const root = document.documentElement;
        // Keep adjacent controls live, including a tab bar added by this click.
        const clip = [Math.max(old.top, rect.top), root.clientWidth - Math.min(old.right, rect.right),
          root.clientHeight - Math.min(old.bottom, rect.bottom), Math.max(old.left, rect.left)];
        root.style.setProperty(`--${name}-clip`, clip.map(value => `${Math.max(0, value)}px`).join(' '));
        incoming.setAttribute(arrival, tag);
      },
    });
    current.current = transition;
    const releaseInput = preserveTransitionNavigation(transition, () => version === revision.current, navigation);
    void transition.ready.catch(() => {});
    const clear = () => {
      releaseLabels();
      releaseInput();
      if (incoming?.getAttribute(arrival) === tag) incoming.removeAttribute(arrival);
      if (current.current !== transition) return;
      current.current = null;
    };
    void transition.finished.then(clear, clear);
    void transition.updateCallbackDone.catch(() => {});
    return transition.updateCallbackDone;
  }, [captions, id, name, navigation]);
  return { panelRef, switchPanel };
}
