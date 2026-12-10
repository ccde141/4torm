import type { ConvectionPlanSnapshot } from './convection-control-client';
import { readConvectionRoundStatus, type ConvectionRoundStatus } from './convection-runtime';
import { useEffect, useRef, useState, type Dispatch, type RefObject,
  type SetStateAction } from 'react';
import { createBackendEventSource } from '../../../lib/backend-client';
import { fetchConvectionRead } from './convection-load-retry';
import { restoreConvectionMessage } from './convection-message-map';
import type { ConvectionTurnMessage } from './ConvectionTurnCard';
import { applyExternalChairEvent, applyExternalPublicEvent, restoreConvectionCompaction, restoreConvectionPublicDraft,
  type ExternalChairMessage, type ExternalRoundEvent } from './convection-external-events';
import type { ConvectionRound } from './convection-round-state';
import { applyConvectionModelRequest, applyConvectionUsage, beginConvectionUsage, restoreConvectionUsage,
  type ConvectionUsage } from './convection-token-usage';
import { compactionFeedbackEvent, compactionFeedbackMessage, type StoredCompactionFeedback } from '../../../components/common/compaction-feedback';
import { compactionActivity, reduceCompactionActivity, type CompactionActivity } from '../../../components/common/compaction-activity';
import type { ModelRequestUsage } from '../../../lib/model-usage';
import type { ConvectionRoomActivity, ConvectionRoomSummary, useConvectionRoomList } from './useConvectionRoomList';
export type { ConvectionRoomSummary } from './useConvectionRoomList';

interface LiveView {
  activeRound?: { round: 'public' | 'chair'; runId: string };
  messages: Array<{ speaker: string; content: string; complete?: boolean }>;
}

interface Snapshot {
  type: 'snapshot'; sessions: ConvectionRoomSummary[];
  activeTranscript?: {
    publicMessages: Array<Parameters<typeof restoreConvectionMessage>[0]>;
    chairMessages: ExternalChairMessage[];
    compactionNotice?: StoredCompactionFeedback;
    chairCompactionNotice?: StoredCompactionFeedback;
  };
  runPlan?: ConvectionPlanSnapshot | null; live?: LiveView; chairLive?: LiveView; missingSessionId?: string;
  compactionProgress?: unknown; chairCompactionProgress?: unknown;
}

type FeedEvent = Snapshot | { type: 'plan-changed'; sessionId: string; runPlan: ConvectionPlanSnapshot | null } | { type: 'session-changed'; sessionId: string }
  | ({ type: 'room-activity-changed'; sessionId: string } & ConvectionRoomActivity)
  | { type: 'model-request'; sessionId: string; scope: 'public' | 'chair'; request: ModelRequestUsage }
  | { type: 'context-event'; sessionId: string; scope: 'public' | 'chair'; event: ExternalRoundEvent }
  | { type: 'round-start'; sessionId: string; runId: string;
      round: 'public' | 'chair'; message: string }
  | { type: 'round-event'; sessionId: string; runId: string;
      round: 'public' | 'chair'; event: ExternalRoundEvent }
  | { type: 'round-end'; sessionId: string; runId: string;
      round: 'public' | 'chair'; status: string; error?: string };

interface FeedBindings extends Pick<ReturnType<typeof useConvectionRoomList>, 'acceptSnapshot' | 'applyRoomActivity' | 'refreshSessions'> {
  active: boolean;
  sessionId: string | null;
  selectedSessionId: RefObject<string | null>;
  publicRequest: RefObject<AbortController | null>;
  chairRequest: RefObject<AbortController | null>;
  setSessions: Dispatch<SetStateAction<ConvectionRoomSummary[]>>;
  setActiveRound: Dispatch<SetStateAction<ConvectionRound>>;
  setActiveRunId: Dispatch<SetStateAction<string | null>>;
  setMessages: Dispatch<SetStateAction<ConvectionTurnMessage[]>>;
  setChairMessages: Dispatch<SetStateAction<ExternalChairMessage[]>>;
  setPublicNotice: Dispatch<SetStateAction<string>>;
  setChairNotice: Dispatch<SetStateAction<string>>;
  setPublicCompaction: Dispatch<SetStateAction<CompactionActivity | undefined>>;
  setChairCompaction: Dispatch<SetStateAction<CompactionActivity | undefined>>;
  onTimelineChange: () => void;
  onPlan: (sessionId: string, plan?: ConvectionPlanSnapshot | null) => void;
  onPublicRound: (sessionId: string, status: ConvectionRoundStatus['status']) => void;
  onMissingSession: (sessionId: string) => void;
}

export function useConvectionConferenceFeed(bindings: FeedBindings): boolean {
  const [disconnected, setDisconnected] = useState(false);
  const latest = useRef(bindings);
  latest.current = bindings;
  useEffect(() => {
    if (!bindings.active) return;
    const sessionId = bindings.sessionId;
    const source = createBackendEventSource(`/api/convection/events${sessionId
      ? `?sessionId=${encodeURIComponent(sessionId)}` : ''}`);
    let closed = false;
    const stale = () => closed || latest.current.selectedSessionId.current !== sessionId;
    let progressRevision = 0;
    let detailRevision = 0;
    let runId: string | null = null;
    let publicRun: { id: string; settled: boolean } | undefined;
    const localRunning = () => Boolean(latest.current.publicRequest.current
      || latest.current.chairRequest.current);
    const handle = (event: FeedEvent) => {
      if (stale()) return;
      if (event.type === 'room-activity-changed') {
        latest.current.applyRoomActivity(event.sessionId, { activeRound: event.activeRound, runPlan: event.runPlan });
        return;
      }
      if (sessionId && event.type === 'snapshot' && event.live?.activeRound?.round === 'public') {
        publicRun = { id: event.live.activeRound.runId, settled: false };
        latest.current.onPublicRound(sessionId, 'running');
      } else if (sessionId && event.type === 'snapshot' && publicRun && !publicRun.settled) {
        const interrupted = publicRun;
        void readConvectionRoundStatus(sessionId).then(result => {
          if (stale() || publicRun !== interrupted || result?.runId !== interrupted.id || result.status === 'running') return;
          publicRun = { id: interrupted.id, settled: true };
          latest.current.onPublicRound(sessionId, result.status);
        }).catch(error => console.error('[convection] public round recovery failed', error));
      }
      if (sessionId && 'sessionId' in event && event.sessionId === sessionId
        && (event.type === 'round-start' || event.type === 'round-end') && event.round === 'public') {
        if (event.type === 'round-start') {
          publicRun = { id: event.runId, settled: false };
          latest.current.onPublicRound(sessionId, 'running');
        } else if (!publicRun || (publicRun.id === event.runId && !publicRun.settled)) {
          if (event.status === 'completed' || event.status === 'aborted' || event.status === 'failed'
            || event.status === 'partial' || event.status === 'paused') {
            publicRun = { id: event.runId, settled: true };
            latest.current.onPublicRound(sessionId, event.status);
          }
        } else return;
      }
      if (event.type === 'plan-changed') {
        if (event.sessionId === sessionId) latest.current.onPlan(event.sessionId, event.runPlan);
      } else if (event.type === 'model-request') {
        applyConferenceModelRequest(latest.current, event);
      } else if (event.type === 'snapshot') {
        progressRevision += 1;
        if (sessionId) latest.current.onPlan(sessionId, event.runPlan);
        latest.current.setPublicCompaction(current => restoreConvectionCompaction(current, event.compactionProgress));
        latest.current.setChairCompaction(current => restoreConvectionCompaction(current, event.chairCompactionProgress));
        const pending = event.live?.activeRound?.round ?? (event.compactionProgress && compactionActivity(event.compactionProgress)?.phase === 'running'
          ? 'public' : compactionActivity(event.chairCompactionProgress)?.phase === 'running' ? 'chair' : null);
        latest.current.acceptSnapshot(event.sessions, sessionId && pending ? { sessionId, round: pending } : undefined);
        if (sessionId && !pending && !localRunning()) latest.current.setSessions(current =>
          restoreConvectionUsage(current, sessionId, event.sessions.find(session => session.id === sessionId) ?? {}));
        if (event.missingSessionId) latest.current.onMissingSession(event.missingSessionId);
        else if (sessionId && event.live?.activeRound && !localRunning()) {
          runId = event.live.activeRound.runId;
          latest.current.onTimelineChange();
          latest.current.setActiveRound(event.live.activeRound.round);
          latest.current.setActiveRunId(runId);
          restoreActiveTranscript(event, latest.current);
        } else if (sessionId && !localRunning()) {
          runId = null;
          latest.current.setActiveRound(pending);
          latest.current.setActiveRunId(null);
          const expectedRevision = progressRevision;
          void reloadMessages(sessionId, latest, () => stale() || localRunning() || runId !== null
            || progressRevision !== expectedRevision);
        }
      } else if (event.type === 'context-event' && event.sessionId === sessionId) {
        progressRevision += 1;
        if (event.event.type === 'compact-start') latest.current.setSessions(current =>
          beginConvectionUsage(current, sessionId, event.scope));
        const setter = event.scope === 'public' ? latest.current.setPublicCompaction : latest.current.setChairCompaction;
        setter(current => reduceCompactionActivity(current, event.event));
        if (!localRunning()) {
          if (event.event.type === 'compact-start') latest.current.setActiveRound(event.scope);
          else { latest.current.setActiveRound(null);
            latest.current.setSessions(current => restoreConvectionUsage(current, sessionId, {}));
            const expectedRevision = progressRevision;
            void reloadMessages(sessionId, latest, () => stale() || runId !== null || progressRevision !== expectedRevision); }
        }
      } else if (event.type === 'session-changed') {
        void reloadRooms(latest, stale, sessionId);
        if (event.sessionId === sessionId && !localRunning() && !runId) {
          const expectedDetailRevision = ++detailRevision;
          const expectedRevision = progressRevision;
          void reloadMessages(sessionId, latest, () => stale() || localRunning() || runId !== null
            || progressRevision !== expectedRevision || detailRevision !== expectedDetailRevision);
        }
      } else if (event.sessionId === sessionId && !localRunning()) {
        if (event.type === 'round-start' && runId !== event.runId) {
          latest.current.onTimelineChange();
          progressRevision += 1;
          runId = event.runId;
          latest.current.setActiveRound(event.round);
          latest.current.setActiveRunId(event.runId);
          latest.current.setSessions(current => beginConvectionUsage(current, sessionId, event.round));
          appendPrompt(latest.current, event.round, event.message);
        } else if (event.type === 'round-event' && (!runId || runId === event.runId)) {
          latest.current.onTimelineChange();
          progressRevision += 1;
          runId = event.runId;
          latest.current.setActiveRound(event.round);
          latest.current.setActiveRunId(event.runId);
          latest.current.setSessions(current => beginConvectionUsage(current, sessionId, event.round));
          applyProgress(latest.current, sessionId, event.round, event.event);
        } else if (event.type === 'round-end' && (!runId || runId === event.runId)) {
          progressRevision += 1;
          runId = null;
          latest.current.onTimelineChange();
          const endRevision = progressRevision;
          void finishRound(sessionId, event.error, latest, () => stale() || localRunning() || runId !== null || progressRevision !== endRevision);
        }
      }
    };
    source.onopen = () => { if (!closed) setDisconnected(false); };
    source.onerror = () => { if (!closed) setDisconnected(true); };
    source.onmessage = message => {
      try { handle(JSON.parse(message.data) as FeedEvent); }
      catch (error) { console.error('[convection] invalid conference event', error); }
    };
    return () => { closed = true; source.close(); setDisconnected(false); };
  }, [bindings.active, bindings.sessionId]);
  return disconnected;
}

/** Context-only requests have no speaker or active conversational round. */
export function applyConferenceModelRequest(bindings: Pick<FeedBindings, 'setSessions'>,
  event: Extract<FeedEvent, { type: 'model-request' }>): void {
  bindings.setSessions(current => applyConvectionModelRequest(current, event.sessionId, event.scope, event.request));
}

function appendPrompt(bindings: FeedBindings, round: 'public' | 'chair', message: string): void {
  if (!message?.trim()) return;
  if (round === 'public') bindings.setMessages(current => [...current,
    { speaker: '人类', content: message, timestamp: new Date().toISOString() }]);
  else bindings.setChairMessages(current => [...current,
    { role: 'user', content: message, timestamp: new Date().toISOString() }]);
}

function applyProgress(bindings: FeedBindings, sessionId: string, round: 'public' | 'chair',
  event: ExternalRoundEvent): void {
  if (event.type === 'model-request') {
    bindings.setSessions(current => applyConvectionModelRequest(current, sessionId, round, event.request));
    return;
  }
  const feedback = compactionFeedbackEvent(event);
  if (feedback !== undefined) (round === 'public' ? bindings.setPublicNotice : bindings.setChairNotice)(feedback ?? '');
  (round === 'public' ? bindings.setPublicCompaction : bindings.setChairCompaction)(current => reduceCompactionActivity(current, event));
  if (event.type === 'usage') {
    bindings.setSessions(current => applyConvectionUsage(current, sessionId, round, event.usage));
    return;
  }
  if (round === 'public') bindings.setMessages(current => applyExternalPublicEvent(current, event));
  else bindings.setChairMessages(current => applyExternalChairEvent(current, event));
}

async function reloadRooms(latest: RefObject<FeedBindings>, stale: () => boolean,
  selectedSessionId: string | null): Promise<void> {
  const rooms = await latest.current.refreshSessions();
  if (rooms && !stale() && selectedSessionId && !rooms.some(room => room.id === selectedSessionId)) {
    latest.current.onMissingSession(selectedSessionId);
  }
}

async function reloadMessages(sessionId: string, latest: RefObject<FeedBindings>,
  stale: () => boolean, ongoingRound?: 'public' | 'chair'): Promise<void> {
  try {
    const response = await fetchConvectionRead(`/api/convection/session/${sessionId}/status`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json() as { publicMessages?: ConvectionTurnMessage[];
      chairMessages?: ExternalChairMessage[]; compactionNotice?: StoredCompactionFeedback;
      chairCompactionNotice?: StoredCompactionFeedback; compactionProgress?: unknown; chairCompactionProgress?: unknown;
      publicLatestTokenUsage?: ConvectionUsage; chairTokenUsage?: ConvectionUsage };
    if (stale()) return;
    latest.current.setMessages(current => [...(data.publicMessages ?? []).map(restoreConvectionMessage),
      ...(ongoingRound ? current.filter(message => message.streaming) : [])]);
    latest.current.setChairMessages(current => [...(data.chairMessages ?? []),
      ...(ongoingRound ? current.filter(message => message.streaming) : [])]);
    latest.current.setPublicNotice(compactionFeedbackMessage(data.compactionNotice));
    latest.current.setChairNotice(compactionFeedbackMessage(data.chairCompactionNotice));
    restoreCompaction(latest.current, data);
    const pending = ongoingRound ?? (compactionActivity(data.compactionProgress)?.phase === 'running'
      ? 'public' : compactionActivity(data.chairCompactionProgress)?.phase === 'running' ? 'chair' : null);
    latest.current.setSessions(current => restoreConvectionUsage(current, sessionId, data, pending));
  } catch (error) { console.error('[convection] conference message sync failed', error); }
}

// Apply the snapshot synchronously: the very next feed frame can already contain more text.
function restoreActiveTranscript(event: Snapshot, bindings: FeedBindings): void {
  const live = event.live;
  if (!live?.activeRound) return;
  const transcript = event.activeTranscript;
  const stored = transcript?.publicMessages ?? live.messages.filter(message => message.complete !== false);
  const publicMessages = stored.map(restoreConvectionMessage);
  const draft = live.messages.at(-1);
  bindings.setMessages(live.activeRound.round === 'public'
    ? restoreConvectionPublicDraft(publicMessages, draft) : publicMessages);
  const chairDraft = event.chairLive?.messages.at(-1);
  bindings.setChairMessages([...(transcript?.chairMessages ?? []),
    ...(live.activeRound.round === 'chair' && chairDraft?.complete === false
      ? [{ role: 'assistant', content: chairDraft.content, streaming: true }] : [])]);
  if (transcript) {
    bindings.setPublicNotice(compactionFeedbackMessage(transcript.compactionNotice));
    bindings.setChairNotice(compactionFeedbackMessage(transcript.chairCompactionNotice));
  }
}

function restoreCompaction(bindings: FeedBindings, data: { compactionProgress?: unknown; chairCompactionProgress?: unknown }): void {
  bindings.setPublicCompaction(current => restoreConvectionCompaction(current, data.compactionProgress));
  bindings.setChairCompaction(current => restoreConvectionCompaction(current, data.chairCompactionProgress));
}

async function finishRound(sessionId: string, error: string | undefined,
  latest: RefObject<FeedBindings>, stale: () => boolean): Promise<void> {
  await reloadMessages(sessionId, latest, stale);
  if (stale()) return;
  // A terminal feed is enough to release candidates even if its status reload was unreachable.
  latest.current.setSessions(current => restoreConvectionUsage(current, sessionId, {}));
  if (error) latest.current.setMessages(current => [...current,
    { speaker: '系统', content: error, timestamp: new Date().toISOString() }]);
  latest.current.setActiveRound(null);
  latest.current.setActiveRunId(null);
  await reloadRooms(latest, stale, sessionId);
}
