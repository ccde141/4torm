import { useEffect, useState } from 'react';
import { createBackendEventSource } from '../../../lib/backend-client';
import { applyCoordinatorFrame, type CoordinatorFrame, type CoordinatorStream } from './coordinator-stream-model';

export function useCoordinatorStream(id: string, active: boolean) {
  const [state, setState] = useState<CoordinatorStream & { id: string; connected: boolean }>({ id, connected: false });
  useEffect(() => {
    if (!active) return;
    let source: EventSource | undefined;
    const connect = () => {
      source?.close(); source = undefined;
      setState(previous => ({ ...(previous.id === id ? previous : {}), id, connected: false }));
      if (document.hidden) return;
      const current = createBackendEventSource(`/api/cyclone/coordinator/calls/${encodeURIComponent(id)}/stream`);
      source = current;
      current.onmessage = event => {
        if (source !== current) return;
        try {
          const frame = JSON.parse(event.data) as CoordinatorFrame;
          setState(previous => ({ ...applyCoordinatorFrame(previous.id === id ? previous : {}, frame), id, connected: true }));
        } catch { setState(previous => ({ ...previous, error: '统筹事件无法读取', connected: false })); }
      };
      current.onerror = () => { if (source === current) setState(previous => ({ ...previous, connected: false })); };
    };
    connect(); document.addEventListener('visibilitychange', connect);
    return () => { const previous = source; source = undefined; previous?.close(); document.removeEventListener('visibilitychange', connect); };
  }, [id, active]);
  return state.id === id ? state : { id, connected: false };
}
