import type { ConvectionPlanSnapshot } from './convection-control-client';
import { backendFetch } from '../../../lib/backend-client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { getAgents } from '../../../store/agent';
import { compactionFeedbackMessage } from '../../../components/common/compaction-feedback';
import { compactionActivity, type CompactionActivity } from '../../../components/common/compaction-activity';
import { shouldLoadConvectionSession } from './convection-session-guards';
import { restoreConvectionMessage } from './convection-message-map';
import { type ConvectionTurnMessage } from './ConvectionTurnCard';
import { getConvectionComposerMode, shouldBlockConvectionSessionSwitch, type ConvectionRound } from './convection-round-state';
import { createLatestRequestGuard } from '../../../lib/latest-request';
import { fetchConvectionRead } from './convection-load-retry';
import { abortConvectionRound, readConvectionRoundStatus, type ConvectionRoundStatus } from './convection-runtime';
import { reconcileConvectionCompaction, reconcileConvectionRound } from './convection-round-recovery';
import type { Agent } from '../../../types';
import { useLocale } from '../../../i18n/LocaleContext';
import { useConvectionConferenceFeed } from './useConvectionConferenceFeed';
import { useConvectionRoomList } from './useConvectionRoomList';
import { restoreConvectionUsage } from './convection-token-usage';

import { restoreConvectionCompaction, type ExternalChairMessage } from './convection-external-events';
import { clearConvectionRoomDrafts } from './convection-composer-drafts';

type ConvMsg = ConvectionTurnMessage;
type CMsg = ExternalChairMessage;

const ACTIVE_SESSION_KEY = 'convection_active_id';

async function readErrorMessage(r: Response, fallback: string): Promise<string> {
  const e = await r.json().catch(() => ({}));
  return e?.error || `${fallback} (HTTP ${r.status})`;
}

export interface ConvectionPageProps {
  active?: boolean;
  onNavigate?: (page: string) => void;
  preselectSession?: string | null;
  onClearPreselect?: () => void;
}

export function useConvectionSessionRuntime({ active = true, preselectSession, onClearPreselect }: ConvectionPageProps) {
  const { t: translate, locale } = useLocale();
  const [agents, setAgents] = useState<Agent[]>([]);
  const { sessions, setSessions, refreshSessions, acceptSnapshot, applyRoomActivity } = useConvectionRoomList(active);
  const [activeId, setActiveIdState] = useState<string | null>(null);
  const selectedSessionId = useRef(activeId);
  const selectionRevision = useRef(0);
  const setActiveId = useCallback((id: string | null) => {
    if (selectedSessionId.current !== id) selectionRevision.current++;
    selectedSessionId.current = id;
    setActiveIdState(id);
  }, []);
  const [msgs, setMsgs] = useState<ConvMsg[]>([]);
  const [cMsgs, setCMsgs] = useState<CMsg[]>([]);
  const [publicNotice, setPublicNotice] = useState('');
  const [chairNotice, setChairNotice] = useState('');
  const [publicCompaction, setPublicCompaction] = useState<CompactionActivity>();
  const [chairCompaction, setChairCompaction] = useState<CompactionActivity>();
  const manualCompaction = useRef<'public' | 'chair' | null>(null);
  const [contextVerification, setContextVerification] = useState<{
    sessionId: string; round: 'public' | 'chair'; started: CompactionActivity;
  } | null>(null);
  const publicStreamRevision = useRef(0);
  const chairStreamRevision = useRef(0);
  const [activeRound, setActiveRound] = useState<ConvectionRound>(null);
  const activeRoundRef = useRef(activeRound);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const visibleRunId = useRef(activeRunId); visibleRunId.current = activeRunId;
  const destructivePending = useRef(false);
  const messagesRef = useRef(msgs); messagesRef.current = msgs;
  const abortRef = useRef<AbortController | null>(null);
  const cAbortRef = useRef<AbortController | null>(null);
  const loadingSessionRef = useRef<string | null>(null);
  const sessionRequestGuard = useRef(createLatestRequestGuard());
  const stoppedRef = useRef(false);   // 用户手动「停止」→ 退回队列入框而非续发
  const [planView, setPlanView] = useState<{ roomId: string; value: ConvectionPlanSnapshot | null;
    progressId?: string; settled?: { plan: ConvectionPlanSnapshot; expiresAt: number } }>();
  const [discussionEnd, setDiscussionEnd] = useState<{ roomId: string; status: 'partial' | 'aborted' | 'failed' | 'crashed' }>();
  const discussionRevision = useRef(0);
  const recordPublicRound = useCallback((roomId: string, status: ConvectionRoundStatus['status']) => {
    if (selectedSessionId.current !== roomId) return;
    discussionRevision.current++;
    if (status === 'aborted' || status === 'failed' || status === 'crashed' || status === 'partial') {
      stoppedRef.current = true;
      setDiscussionEnd({ roomId, status });
    } else {
      if (status === 'paused') stoppedRef.current = true;
      setDiscussionEnd(undefined);
    }
  }, []);
  const planRevision = useRef(0);
  const timelineRevision = useRef(0);
  const plan = planView?.roomId === activeId ? planView.value : null;
  const effectiveRound = activeRound ?? (plan && plan.state !== 'paused' ? 'public' : null);
  activeRoundRef.current = effectiveRound;
  const busy = effectiveRound === 'public';
  const cBusy = effectiveRound === 'chair';
  const applyPlan = useCallback((roomId: string, value?: ConvectionPlanSnapshot | null) => {
    if (selectedSessionId.current !== roomId) return;
    planRevision.current++;
    if (activeRoundRef.current === 'public' && (value?.state === 'pause_pending' || value?.state === 'paused')) {
      stoppedRef.current = true;
    }
    const expiresAt = Date.now() + 800;
    setPlanView(previous => {
      const sameRoom = previous?.roomId === roomId ? previous : undefined;
      if (value) {
        const resume = sameRoom?.value?.state === 'paused' && value.currentStepIndex > 0;
        const sameDiscussion = resume || sameRoom?.value?.runId === value.runId;
        return { roomId, value, progressId: sameDiscussion ? sameRoom?.progressId ?? value.runId : value.runId };
      }
      if (!sameRoom) return { roomId, value: null };
      const last = sameRoom.value;
      if (!last) return sameRoom;
      // Keep the final committed lamp visible even when the server clears the run in the next frame.
      const settled = last.currentStepIndex === last.steps.length ? { plan: last, expiresAt } : undefined;
      return { ...sameRoom, value: null, settled };
    });
  }, []);
  const settled = planView?.settled;
  useEffect(() => {
    if (!settled) return;
    const timer = window.setTimeout(() => setPlanView(previous => previous?.settled === settled
      ? { ...previous, settled: undefined } : previous), Math.max(0, settled.expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [settled]);
  const readPlan = useCallback(async (roomId: string) => {
    const version = planRevision.current;
    const response = await fetchConvectionRead(`/api/convection/session/${roomId}/status`);
    if (!response.ok) throw new Error(await readErrorMessage(response, translate('convection.page.loadSessionFailed')));
    const data = await response.json();
    if (version === planRevision.current) applyPlan(roomId, data.runPlan);
  }, [applyPlan, translate]);

  const refreshAgents = useCallback(async () => { try { setAgents(await getAgents()); } catch (e) { console.error('[convection] 加载 agents 失败', e); } }, []);
  // 5s 轮询 agent（仅当前页面活跃时跑，避免切走后后台持续刷请求）
  useEffect(() => { if (!active) return; refreshAgents(); const t = setInterval(refreshAgents, 5000); return () => clearInterval(t); }, [refreshAgents, active]);

  const feedDisconnected = useConvectionConferenceFeed({
    active, sessionId: activeId, selectedSessionId, publicRequest: abortRef, chairRequest: cAbortRef,
    refreshSessions, acceptSnapshot, applyRoomActivity,
    setSessions, setActiveRound, setActiveRunId, setMessages: setMsgs,
    setChairMessages: setCMsgs,
    setPublicNotice, setChairNotice, setPublicCompaction, setChairCompaction,
    onPlan: applyPlan, onPublicRound: recordPublicRound, onTimelineChange: () => { timelineRevision.current++; },
    onMissingSession: id => {
      if (activeId !== id) return;
      clearConvectionRoomDrafts(id);
      localStorage.removeItem(ACTIVE_SESSION_KEY);
      setActiveId(null); setMsgs([]); setCMsgs([]);
      setPublicNotice(''); setChairNotice('');
      setPublicCompaction(undefined); setChairCompaction(undefined);
      setActiveRound(null); setActiveRunId(null);
    },
  });

  const activeSession = sessions.find(s => s.id === activeId);
  const publicComposerMode = getConvectionComposerMode(effectiveRound, 'public');
  const chairComposerMode = getConvectionComposerMode(effectiveRound, 'chair');

  // 加载会话消息
  const loadSession = useCallback(async (id: string) => {
    const hasLocalRound = abortRef.current !== null || cAbortRef.current !== null;
    if (shouldBlockConvectionSessionSwitch(activeId, id, hasLocalRound)) return;
    if (!shouldLoadConvectionSession(id, activeId, loadingSessionRef.current)) return;
    const request = sessionRequestGuard.current.begin();
    publicStreamRevision.current += 1; chairStreamRevision.current += 1;
    loadingSessionRef.current = id;
    if (selectedSessionId.current !== id) stoppedRef.current = false;
    setActiveId(id);
    setPlanView(undefined);
    setDiscussionEnd(undefined);
    const discussionAtLoad = ++discussionRevision.current;
    const planAtLoad = ++planRevision.current;
    const timelineAtLoad = ++timelineRevision.current;
    setMsgs([]); setCMsgs([]);
    setContextVerification(null);
    setPublicNotice(''); setChairNotice('');
    setPublicCompaction(undefined); setChairCompaction(undefined);
    setActiveRound(null);
    setActiveRunId(null);
    localStorage.setItem(ACTIVE_SESSION_KEY, id);
    try {
      const r = await fetchConvectionRead(`/api/convection/session/${id}/status`);
      if (!request.isCurrent()) return;
      if (!r.ok) {
        if (r.status === 404 && localStorage.getItem(ACTIVE_SESSION_KEY) === id) {
          clearConvectionRoomDrafts(id);
          localStorage.removeItem(ACTIVE_SESSION_KEY);
          setActiveId(null);
          setMsgs([]);
          setCMsgs([]);
          return;
        }
        alert(await readErrorMessage(r, translate('convection.page.loadSessionFailed')));
        return;
      }
      const d = await r.json();
      if (request.isCurrent() && planAtLoad === planRevision.current) applyPlan(id, d.runPlan);
      if (!request.isCurrent() || timelineRevision.current !== timelineAtLoad) return;
      const status = await readConvectionRoundStatus(id);
      if (!request.isCurrent() || timelineRevision.current !== timelineAtLoad) return;
      if (discussionAtLoad === discussionRevision.current && status?.round === 'public') recordPublicRound(id, status.status);
      const runtime = status?.status === 'running' ? status : null;
      const pending = runtime?.round ?? (compactionActivity(d.compactionProgress)?.phase === 'running'
        ? 'public' : compactionActivity(d.chairCompactionProgress)?.phase === 'running' ? 'chair' : null);
      setSessions(current => restoreConvectionUsage(current, id, d, pending));
      setMsgs((d.publicMessages || []).map(restoreConvectionMessage));
      setCMsgs(d.chairMessages || []);
      setPublicNotice(compactionFeedbackMessage(d.compactionNotice));
      setChairNotice(compactionFeedbackMessage(d.chairCompactionNotice));
      setPublicCompaction(compactionActivity(d.compactionProgress));
      setChairCompaction(compactionActivity(d.chairCompactionProgress));
      setActiveRound(runtime?.round ?? (compactionActivity(d.compactionProgress)?.phase === 'running'
        ? 'public' : compactionActivity(d.chairCompactionProgress)?.phase === 'running' ? 'chair' : null));
      setActiveRunId(runtime?.runId ?? null);
    } catch (e) { if (request.isCurrent()) { console.error('[convection] load session failed', e); alert(`${translate('convection.page.loadSessionFailed')}: ${(e as Error).message}`); } }
    finally { if (loadingSessionRef.current === id) loadingSessionRef.current = null; }
  }, [activeId, applyPlan, recordPublicRound, setActiveId, setSessions, translate]);

  // 中心状态可纠正断流或缺少终止帧造成的本地忙碌残留。
  useEffect(() => {
    if (!active || !activeId || !effectiveRound) return;
    if (manualCompaction.current || (!activeRunId && (publicCompaction?.phase === 'running'
      || chairCompaction?.phase === 'running'))) return;
    if ((abortRef.current || cAbortRef.current) && !activeRunId) return;
    let cancelled = false;
    const sync = async () => {
      try {
        const result = await reconcileConvectionRound({
          readRound: () => readConvectionRoundStatus(activeId),
          loadMessages: async () => {
            const r = await backendFetch(`/api/convection/session/${activeId}/status`);
            if (!r.ok) throw new Error(await readErrorMessage(r, translate('convection.page.reloadFailed')));
            return r.json();
          },
          settle: (data, terminal) => {
            if (cancelled || (visibleRunId.current && terminal.runId !== visibleRunId.current)) return;
            applyPlan(activeId, data.runPlan);
            if (terminal.round === 'public' || (!terminal.round && effectiveRound === 'public')) {
              recordPublicRound(activeId, terminal.status);
            }
            abortRef.current?.abort();
            cAbortRef.current?.abort();
            const restored = (data.publicMessages || []).map(restoreConvectionMessage);
            if (terminal.status === 'failed' || terminal.status === 'crashed') {
              restored.push({ speaker: '系统', content: terminal.errorMessage || '对流轮次失败',
                timestamp: new Date().toISOString() });
            }
            setMsgs(restored);
            setCMsgs(data.chairMessages || []);
            setPublicNotice(compactionFeedbackMessage(data.compactionNotice));
            setChairNotice(compactionFeedbackMessage(data.chairCompactionNotice));
            setPublicCompaction(compactionActivity(data.compactionProgress));
            setChairCompaction(compactionActivity(data.chairCompactionProgress));
            setSessions(current => restoreConvectionUsage(current, activeId, data));
            setActiveRound(null);
            setActiveRunId(null);
            refreshSessions();
          },
        });
        if (cancelled) return;
        if (result.status === 'running') {
          setActiveRound(result.runtime.round);
          setActiveRunId(result.runtime.runId);
        }
      } catch (e) {
        if (!cancelled) console.error('[convection] 同步运行状态失败', e);
      }
    };
    const timer = setInterval(sync, 2000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [active, activeId, effectiveRound, activeRunId, publicCompaction?.phase, chairCompaction?.phase,
    refreshSessions, translate, applyPlan, recordPublicRound, setSessions]);

  const requestRoundAbort = useCallback(async (
    controller: AbortController | null,
    returnQueuedMessages: boolean,
  ) => {
    if (!activeId) return;
    if (returnQueuedMessages) stoppedRef.current = true;
    if (manualCompaction.current && controller) {
      controller.abort();
      return;
    }
    try {
      await abortConvectionRound(activeId, activeRunId ?? undefined);
      controller?.abort();
    } catch (error) {
      alert(`${translate('convection.page.requestFailed', {
        detail: (error as Error).message || translate('convection.page.unknownError'),
      })}`);
    }
  }, [activeId, activeRunId, translate]);

  // 明确导航目标优先于本地恢复；运行中的轮次先收口再切换。
  useEffect(() => {
    if (!active || (preselectSession && activeRound)) return;
    const target = preselectSession ?? localStorage.getItem(ACTIVE_SESSION_KEY);
    if (!target) return;
    void loadSession(target).then(() => {
      if (preselectSession) onClearPreselect?.();
    });
  }, [active, activeRound, loadSession, onClearPreselect, preselectSession]);

  const reloadCommittedContext = useCallback(async (sessionId: string,
    ongoing?: { round: 'public' | 'chair'; revision: number },
    verification?: { signal: AbortSignal; isCurrent(): boolean }) => {
    try {
      const planAtRead = planRevision.current;
      const timelineAtRead = timelineRevision.current;
      const path = `/api/convection/session/${sessionId}/status`;
      const response = verification ? await backendFetch(path, { signal: verification.signal })
        : await fetchConvectionRead(path);
      if (!response.ok) throw new Error(await readErrorMessage(response, translate('convection.page.reloadFailed')));
      const data = await response.json();
      if (selectedSessionId.current !== sessionId || timelineRevision.current !== timelineAtRead) return;
      if (verification && !verification.isCurrent()) return;
      if (ongoing && (ongoing.round === 'public' ? publicStreamRevision : chairStreamRevision).current !== ongoing.revision) return;
      if (planRevision.current === planAtRead) applyPlan(sessionId, data.runPlan);
      setMsgs(current => [...(data.publicMessages ?? []).map(restoreConvectionMessage),
        ...(ongoing ? current.filter(message => message.streaming) : [])]);
      setCMsgs(current => [...(data.chairMessages ?? []),
        ...(ongoing ? current.filter(message => message.streaming) : [])]);
      setPublicNotice(compactionFeedbackMessage(data.compactionNotice));
      setChairNotice(compactionFeedbackMessage(data.chairCompactionNotice));
      setPublicCompaction(current => restoreConvectionCompaction(current, data.compactionProgress));
      setChairCompaction(current => restoreConvectionCompaction(current, data.chairCompactionProgress));
      const pending = ongoing?.round ?? (compactionActivity(data.compactionProgress)?.phase === 'running'
        ? 'public' : compactionActivity(data.chairCompactionProgress)?.phase === 'running' ? 'chair' : null);
      setSessions(current => restoreConvectionUsage(current, sessionId, data, pending));
      return data;
    } catch (error) { if (!verification) console.error('[convection] committed context sync failed', error); }
  }, [translate, applyPlan, setSessions]);

  useEffect(() => {
    if (!contextVerification || !active || activeRunId || activeId !== contextVerification.sessionId) return;
    const check = contextVerification;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && selectedSessionId.current === check.sessionId
      && !visibleRunId.current && !abortRef.current && !cAbortRef.current;
    const setter = check.round === 'public' ? setPublicCompaction : setChairCompaction;
    void reconcileConvectionCompaction({ scope: check.round, signal: controller.signal,
      readContext: () => reloadCommittedContext(check.sessionId, undefined, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5_000)]), isCurrent: current,
      }),
    }).then(result => {
      if (!current()) return;
      const progress = result.status === 'unconfirmed' ? undefined : compactionActivity(
        check.round === 'public' ? result.context.compactionProgress : result.context.chairCompactionProgress);
      if (result.status !== 'running') {
        if (!progress) setter({ ...check.started, id: `pending-check-${Date.now()}`, phase: 'failed',
          updatedAt: Date.now(), message: translate('compaction.status.unconfirmed') });
        if (check.round === 'public' && progress?.phase !== 'completed') stoppedRef.current = true;
        setActiveRound(null); setActiveRunId(null);
      }
      setContextVerification(value => value === check ? null : value);
    }).catch(error => { if (current()) console.error('[convection] context verification failed', error); });
    return () => controller.abort();
  }, [active, activeId, activeRunId, contextVerification, reloadCommittedContext, translate]);

  return {
    translate, locale, agents, sessions, activeSession,
    setSessions, activeId, selectedSessionId, selectionRevision, setActiveId, msgs,
    setMsgs, cMsgs, setCMsgs, publicNotice, setPublicNotice,
    chairNotice, setChairNotice, publicCompaction, setPublicCompaction, chairCompaction,
    setChairCompaction, activeRunId, setActiveRunId, activeRound: effectiveRound, setActiveRound,
    activeRoundRef, publicStreamRevision, chairStreamRevision, manualCompaction, setContextVerification,
    busy, cBusy, abortRef, cAbortRef, destructivePending,
    messagesRef, stoppedRef, timelineRevision, refreshSessions, loadSession, feedDisconnected,
    plan, readPlan, progressPlan: plan ?? (planView?.roomId === activeId ? settled?.plan : undefined),
    progressId: planView?.roomId === activeId ? planView.progressId : undefined,
    discussionEnd: discussionEnd?.roomId === activeId ? discussionEnd.status : undefined, recordPublicRound,
    publicComposerMode, chairComposerMode, requestRoundAbort,
    reloadCommittedContext,
  };
}
