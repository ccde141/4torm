import { useCallback, useEffect, useRef, useState } from 'react';
import type { CurrentInputEstimate, ModelUsageProgress } from '../../../lib/model-usage';
import type { ConvectionPlanSnapshot } from './convection-control-client';
import { fetchConvectionRead } from './convection-load-retry';
import { mergeConvectionSessions, type ConvectionUsage, type ConvectionUsagePending } from './convection-token-usage';

export interface ConvectionRoomActivity {
  activeRound: { round: 'public' | 'chair'; runId: string; startedAt: string } | null;
  runPlan: ConvectionPlanSnapshot | null;
}

export interface ConvectionRoomSummary extends Partial<ConvectionRoomActivity> {
  publicCurrentInput?: CurrentInputEstimate;
  chairCurrentInput?: CurrentInputEstimate;
  id: string; title: string; chairAgentId: string; participantAgentIds: string[];
  topic: string; messageCount: number; tokenEstimate: number;
  tokenUsage?: ConvectionUsage;
  publicLatestTokenUsage?: ConvectionUsage;
  chairTokenUsage?: ConvectionUsage;
  publicModelUsage?: ModelUsageProgress;
  chairModelUsage?: ModelUsageProgress;
  usagePending?: ConvectionUsagePending;
  updatedAt: string;
}

interface RoomListRead {
  result: Promise<ConvectionRoomSummary[] | undefined>;
  changes: Map<string, ConvectionRoomActivity>;
  changedAgain: boolean;
}

export function useConvectionRoomList(active: boolean) {
  const [sessions, setSessions] = useState<ConvectionRoomSummary[]>([]);
  const knownRooms = useRef(new Set<string>());
  const reading = useRef<RoomListRead | undefined>(undefined);
  const acceptSnapshot = useCallback((rooms: ConvectionRoomSummary[],
    pending?: { sessionId: string; round: 'public' | 'chair' }) => {
    reading.current = undefined;
    knownRooms.current = new Set(rooms.map(room => room.id));
    setSessions(current => mergeConvectionSessions(current, rooms, pending));
  }, []);

  const refreshSessions = useCallback((): Promise<ConvectionRoomSummary[] | undefined> => {
    if (reading.current) {
      reading.current.changedAgain = true;
      return reading.current.result;
    }
    const request: RoomListRead = { result: Promise.resolve(undefined), changes: new Map(), changedAgain: false };
    reading.current = request;
    request.result = (async () => {
      try {
        do {
          request.changedAgain = false;
          request.changes.clear();
          const response = await fetchConvectionRead('/api/convection/list');
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const rooms = await response.json() as ConvectionRoomSummary[];
          if (reading.current !== request) return;
          if (!request.changedAgain) {
            // Activity can arrive while list metadata is in flight. The newer seat always wins.
            const merged = rooms.map(room => request.changes.has(room.id)
              ? { ...room, ...request.changes.get(room.id) } : room);
            acceptSnapshot(merged);
            return merged;
          }
        } while (request.changedAgain);
      } catch (error) { console.error('[convection] conference list sync failed', error); }
      finally { if (reading.current === request) reading.current = undefined; }
    })();
    return request.result;
  }, [acceptSnapshot]);

  const applyRoomActivity = useCallback((id: string, activity: ConvectionRoomActivity) => {
    if (knownRooms.current.has(id)) {
      setSessions(current => current.map(room => room.id === id ? { ...room, ...activity } : room));
    } else if (!reading.current?.changes.has(id)) {
      // An activity frame can be the first notice of a newly created room.
      void refreshSessions();
    }
    reading.current?.changes.set(id, activity);
  }, [refreshSessions]);

  useEffect(() => {
    if (active) void refreshSessions();
    return () => { reading.current = undefined; };
  }, [active, refreshSessions]);

  return { sessions, setSessions, refreshSessions, acceptSnapshot, applyRoomActivity };
}
