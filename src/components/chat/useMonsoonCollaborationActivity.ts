import { useEffect, useState } from 'react';
import { createBackendEventSource } from '../../lib/backend-client';
import { readCollaborationSnapshot, type CollaborationActivity } from './collaboration-timeline';

const empty: readonly CollaborationActivity[] = [];
export type CollaborationConnection = 'loading' | 'ready' | 'unavailable';

export function useMonsoonCollaborationActivity(active: boolean, agentId: string | undefined, sessionId: string | null) {
  const key = active && agentId && sessionId ? JSON.stringify([agentId, sessionId]) : undefined;
  const [snapshot, setSnapshot] = useState<{
    key: string; events: readonly CollaborationActivity[]; fingerprint: string;
    connection: Exclude<CollaborationConnection, 'loading'>;
  }>();

  useEffect(() => {
    if (!key || !agentId || !sessionId) return;
    const query = new URLSearchParams({ agentId, sessionId });
    const source = createBackendEventSource(`/api/conversation/collaboration-activity?${query}`);
    let live = true;
    source.onmessage = event => {
      if (!live) return;
      const events = readCollaborationSnapshot(event.data);
      if (!events) return;
      const fingerprint = JSON.stringify(events);
      setSnapshot(previous => previous?.key === key && previous.fingerprint === fingerprint && previous.connection === 'ready'
        ? previous : { key, events, fingerprint, connection: 'ready' });
    };
    source.onerror = () => {
      if (!live) return;
      setSnapshot(previous => previous?.key === key
        ? previous.connection === 'unavailable' ? previous : { ...previous, connection: 'unavailable' }
        : { key, events: empty, fingerprint: '', connection: 'unavailable' });
    };
    // EventSource reconnects itself. Until the next good snapshot the last view stays visible.
    return () => { live = false; source.close(); };
  }, [key, agentId, sessionId]);

  return snapshot?.key === key && snapshot
    ? { events: snapshot.events, connection: snapshot.connection }
    : { events: empty, connection: 'loading' as const };
}
