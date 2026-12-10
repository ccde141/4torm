import { useCallback, useEffect, useState } from 'react';

/** A refresh preserves the current page. A change of resource clears it. */
export function useOverviewQuery<T>(identity: string, load: (signal: AbortSignal) => Promise<T>,
  refreshMs?: number, refreshVersion?: string) {
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt(previous => previous + 1), []);
  const [snapshot, setSnapshot] = useState<{ identity: string; data?: T; error?: string }>();

  useEffect(() => {
    const lifetime = new AbortController();
    let pending = false;
    const refresh = async () => {
      if (pending || document.hidden || lifetime.signal.aborted) return;
      pending = true;
      try {
        const data = await load(lifetime.signal);
        if (!lifetime.signal.aborted) setSnapshot({ identity, data });
      } catch (failure) {
        if (lifetime.signal.aborted) return;
        setSnapshot(previous => ({
          identity, data: previous?.identity === identity ? previous.data : undefined,
          error: failure instanceof Error ? failure.message : String(failure),
        }));
      } finally { pending = false; }
    };
    void refresh();
    document.addEventListener('visibilitychange', refresh);
    const timer = refreshMs ? window.setInterval(refresh, refreshMs) : undefined;
    return () => {
      lifetime.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [attempt, identity, load, refreshMs, refreshVersion]);

  const current = snapshot?.identity === identity ? snapshot : undefined;
  return { ...current, loading: !current, retry };
}
