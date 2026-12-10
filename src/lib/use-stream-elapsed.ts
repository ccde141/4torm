import { useEffect, useState } from 'react';

function timestamp(value: number | string | null | undefined): number | undefined {
  const time = typeof value === 'string' ? Date.parse(value) : value;
  return typeof time === 'number' && Number.isFinite(time) ? time : undefined;
}

/** The caller supplies an observed or server-owned phase start. Unknown starts stay unknown. */
export function useStreamElapsed(startedAt?: string | number | null, endedAt?: string | number | null) {
  const start = timestamp(startedAt);
  const end = timestamp(endedAt);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (start === undefined || end !== undefined) return;
    const anchor = start;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const time = Date.now();
      setNow(time);
      timer = setTimeout(tick, 1000 - (Math.max(0, time - anchor) % 1000));
    };
    timer = setTimeout(tick, 0);
    return () => clearTimeout(timer);
  }, [start, end]);
  return start === undefined ? undefined : Math.floor(Math.max(0, (end ?? now) - start) / 1000);
}
