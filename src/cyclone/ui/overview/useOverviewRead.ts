import { useEffect, useRef, useState } from 'react';

/** Serial, cancellable observation. Keeps the last snapshot visible on failure;
 * tab hiding pauses polling and resuming refreshes immediately. */
export function useOverviewRead<T>(key: string, enabled: boolean, read: (signal: AbortSignal) => Promise<T>,
  switchPage?: (commit: () => void) => void) {
  const reader = useRef(read); reader.current = read;
  const displayed = useRef<string | null>(null);
  const [state, setState] = useState<{ key: string; data?: T; error?: string }>({ key });
  const [revision, refresh] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let timer: number | undefined;
    let pending = false;
    async function poll() {
      if (pending || controller.signal.aborted) return;
      window.clearTimeout(timer);
      if (document.hidden) return;
      pending = true;
      try {
        const data = await reader.current(controller.signal);
        if (controller.signal.aborted) return;
        const commit = () => {
          if (controller.signal.aborted) return;
          displayed.current = key;
          setState({ key, data });
        };
        if (switchPage && displayed.current !== null && displayed.current !== key) switchPage(commit);
        else commit();
      } catch (error) {
        if (!controller.signal.aborted) setState(previous => ({ key,
          data: previous.key === key || switchPage ? previous.data : undefined,
          error: error instanceof Error ? error.message : String(error) }));
      } finally {
        pending = false;
        if (!controller.signal.aborted && !document.hidden) timer = window.setTimeout(poll, 5_000);
      }
    }
    void poll();
    document.addEventListener('visibilitychange', poll);
    return () => { controller.abort(); window.clearTimeout(timer); document.removeEventListener('visibilitychange', poll); };
  }, [key, enabled, revision, switchPage]);
  return { ...(state.key === key || switchPage ? state : { key }), refresh: () => refresh(value => value + 1) };
}
