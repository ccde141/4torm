import type { ConvectionPlanInput } from './convection-control-client';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type SetStateAction } from 'react';
import { useConfirm } from '../../../components/common/ConfirmDialog';
import { compactionFeedbackEvent } from '../../../components/common/compaction-feedback';
import { compactionActivity, reduceCompactionActivity, type CompactionActivity } from '../../../components/common/compaction-activity';
import { MAX_QUEUE } from '../../../components/chat/QueuedChips';
import { useDroppedPathInput } from '../../../lib/useDroppedPathInput';
import { streamUrl } from '../../../lib/apiBase';
import { ClientFrameworkError } from '../../../api/error-contract';
import { ConvectionHttpError, streamConvectionSSE } from './convection-sse';
import { applyExternalChairEvent, applyExternalPublicEvent, type ExternalRoundEvent } from './convection-external-events';
import { normalizeConvectionRound } from './convection-round-state';
import { readConvectionRound } from './convection-runtime';
import { resetConvectionContext, compactConvectionContext, compactConvectionChairContext, resetConvectionChairContext } from './convection-control-client';
import { applyConvectionModelRequest, applyConvectionUsage, beginConvectionUsage, restoreConvectionUsage } from './convection-token-usage';
import type { useConvectionSessionRuntime } from './useConvectionSessionRuntime';
import { clearAcceptedConvectionDraft, hasCommittedConvectionInput, readConvectionDrafts, setConvectionDraft,
  subscribeConvectionDrafts, type ComposerDraft } from './convection-composer-drafts';

export function useConvectionTurns(runtime: ReturnType<typeof useConvectionSessionRuntime>, active: boolean) {
  const {
    translate, setSessions, activeId, selectedSessionId, setMsgs,
    setCMsgs, setPublicNotice, setChairNotice, setPublicCompaction, setChairCompaction,
    setActiveRunId, activeRound, setActiveRound, activeRoundRef, publicStreamRevision,
    chairStreamRevision, manualCompaction, setContextVerification, busy, cBusy,
    abortRef, cAbortRef, destructivePending, stoppedRef, refreshSessions,
    reloadCommittedContext, timelineRevision, recordPublicRound,
  } = runtime;
  const confirm = useConfirm();
  const composerDrafts = useSyncExternalStore(subscribeConvectionDrafts, readConvectionDrafts, readConvectionDrafts);
  const roomDraft = activeId ? composerDrafts.get(activeId) : undefined;
  const input = roomDraft?.public?.text ?? '';
  const cInput = roomDraft?.chair?.text ?? '';
  const pendingPublicDraft = useRef<ComposerDraft | undefined>(undefined);
  const publicDraftPending = Boolean(roomDraft?.public && pendingPublicDraft.current === roomDraft.public);
  const setInput = useCallback((value: SetStateAction<string>) => {
    if (activeId && selectedSessionId.current === activeId) setConvectionDraft(activeId, 'public', value);
  }, [activeId, selectedSessionId]);
  const setCInput = useCallback((value: string) => {
    if (activeId && selectedSessionId.current === activeId) setConvectionDraft(activeId, 'chair', value);
  }, [activeId, selectedSessionId]);
  // 主对话框消息队列：运行期发送先入队，回合收口后逐条继续发送。
  const queueRef = useRef(new Map<string, string[]>());
  const queuedRoomRef = useRef<string | null>(null);
  const speakRef = useRef<(t?: string) => void>(() => {});
  const [queueRevision, bumpQueue] = useState(0);
  const enqueueMsg = (sid: string, text: string): boolean => {
    let q = queueRef.current.get(sid);
    if (!q) { q = []; queueRef.current.set(sid, q); }
    if (q.length >= MAX_QUEUE) return false;
    q.push(text); bumpQueue(t => t + 1); return true;
  };
  const removeQueuedMsg = (sid: string, i: number) => {
    const q = queueRef.current.get(sid);
    if (!q || i < 0 || i >= q.length) return;
    q.splice(i, 1);
    if (!q.length) queueRef.current.delete(sid);
    bumpQueue(t => t + 1);
  };
  const restoreQueueToDraft = useCallback((sid: string, first?: string) => {
    const q = queueRef.current.get(sid) ?? [];
    if (!first && !q.length) return;
    queueRef.current.delete(sid);
    setConvectionDraft(sid, 'public', current => [first, ...q, current].filter(value => value?.trim()).join('\n'));
  }, []);
  useEffect(() => () => {
    for (const roomId of queueRef.current.keys()) restoreQueueToDraft(roomId);
  }, [restoreQueueToDraft]);
  const queue = activeId ? (queueRef.current.get(activeId) ?? []) : [];
  const convRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const cInputRef = useRef<HTMLTextAreaElement>(null);
  // 桌面端：拖入文件 → 路径进「主对话框（发言）」，绕开会议助理私聊栏（cInput）
  useDroppedPathInput(setInput, inputRef, active && Boolean(activeId));
  useLayoutEffect(() => {
    if (active) resizeComposer(inputRef.current, input);
  }, [input, active, activeId]);
  useLayoutEffect(() => {
    if (active) resizeComposer(cInputRef.current, cInput);
  }, [cInput, active, activeId]);
  const approveReset = async (scope: 'public' | 'chair', sessionId: string) => {
    if (destructivePending.current) return false;
    destructivePending.current = true;
    try {
      const approved = await confirm({
        title: translate(scope === 'public' ? 'convection.page.resetPublicTitle' : 'convection.page.resetChairTitle'),
        message: translate(scope === 'public' ? 'convection.page.resetPublicMessage' : 'convection.page.resetChairMessage'),
        confirmText: translate('convection.page.resetConfirm'), danger: true,
      });
      if (!approved || selectedSessionId.current !== sessionId || activeRoundRef.current !== null) {
        destructivePending.current = false;
        return false;
      }
      return true;
    } catch (error) { destructivePending.current = false; throw error; }
  };
  const handleSpeak = async (textArg?: string, plan?: ConvectionPlanInput, toolbarCommand = false) => {
    if (!activeId || selectedSessionId.current !== activeId) return;
    const fromQueue = typeof textArg === 'string' && !toolbarCommand;   // 出队续发：文本显式传入，不读输入框
    const draft = readConvectionDrafts().get(activeId)?.public;
    const typed = draft?.text.trim() ?? '';
    const msg = (textArg ?? typed).trim();
    const submitted = !fromQueue && (!toolbarCommand || (typed.startsWith('/') && msg.startsWith(typed))) ? draft : undefined;
    const accept = () => clearAcceptedConvectionDraft(activeId, 'public', submitted);
    const releasePending = () => {
      if (pendingPublicDraft.current === submitted) pendingPublicDraft.current = undefined;
    };
    const returnQueued = () => {
      if (selectedSessionId.current === activeId) restoreQueueToDraft(activeId, msg);
    };
    if (!msg && !plan) return;
    if (submitted && pendingPublicDraft.current === submitted) return;
    if (plan && (busy || cBusy || abortRef.current || cAbortRef.current)) return;
    if (cBusy || cAbortRef.current) {
      if (fromQueue) returnQueued();
      return;
    }
    if (!fromQueue && (busy || abortRef.current)) {    // 运行期：入队，不打断当前轮
      if (enqueueMsg(activeId, msg)) accept();
      return;
    }
    if (!plan && msg === '/reset' && !await approveReset('public', activeId)) {
      if (fromQueue) returnQueued();
      return;
    }
    pendingPublicDraft.current = submitted;
    stoppedRef.current = false;
    setSessions(current => beginConvectionUsage(current, activeId, 'public'));

    // 指令拦截
    if (!plan && (msg === '/reset' || msg === '/compact' || msg === '/reset summary')) {
      const mode = msg === '/reset' ? 'clean' : 'summary';
      setActiveRound('public');
      setActiveRunId(null);
      const ctrl = new AbortController();
      abortRef.current = ctrl; manualCompaction.current = 'public';
      const startedAt = Date.now();
      let acknowledged = false;
      const started: CompactionActivity = { id: `pending-${startedAt}`, phase: 'running', operation: mode === 'clean' ? 'reset' : 'compact', startedAt, updatedAt: startedAt };
      setContextVerification(null); setPublicCompaction(started);
      try {
        await (mode === 'summary' ? compactConvectionContext(activeId, ctrl.signal)
          : resetConvectionContext(activeId, mode, ctrl.signal));
        acknowledged = true;
        accept();
        setPublicCompaction(current => current ? { ...current, phase: 'completed', updatedAt: Date.now(), message: undefined } : current);
        refreshSessions();
      } catch (e) {
        if (fromQueue) returnQueued();
        const errorKey = mode === 'summary' ? 'convection.page.compactFailed' : 'convection.page.resetFailed';
        setPublicCompaction(current => ({ ...(current ?? started),
          phase: 'running', updatedAt: Date.now(), message: translate(ctrl.signal.aborted
            ? 'compaction.status.checkingStop' : 'compaction.status.checkingConnection') }));
        if (!ctrl.signal.aborted) console.error(`[convection] ${translate(errorKey)}`, e);
      } finally {
        releasePending();
        if (mode === 'clean') destructivePending.current = false;
        abortRef.current = null; manualCompaction.current = null;
        const saved = await reloadCommittedContext(activeId, undefined, {
          signal: AbortSignal.timeout(5_000), isCurrent: () => selectedSessionId.current === activeId,
        });
        if (acknowledged && !saved) setSessions(current => restoreConvectionUsage(current, activeId, {}));
        if (selectedSessionId.current === activeId && (acknowledged || (saved
          && compactionActivity(saved.compactionProgress)?.phase !== 'running'))) {
          const progress = compactionActivity(saved?.compactionProgress);
          if (!acknowledged && progress?.phase !== 'completed') {
            stoppedRef.current = true;
            if (!progress) setPublicCompaction({ ...started, phase: 'failed', updatedAt: Date.now(),
              message: translate('compaction.status.unconfirmed') });
          }
          setActiveRound(null); setActiveRunId(null);
        } else if (selectedSessionId.current === activeId) setContextVerification({ sessionId: activeId, round: 'public', started });
        if (queueRef.current.has(activeId) || stoppedRef.current) bumpQueue(value => value + 1);
      }
      return;
    }

    setContextVerification(null);
    setActiveRound('public');
    setActiveRunId(null);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const optimisticPrompt = { speaker: '人类', content: msg, timestamp: new Date().toISOString() };
    if (msg) setMsgs(prev => [...prev, optimisticPrompt]);
    let preserveServerRound = false;
    let completed = false;
    let runId: string | undefined;
    let acknowledged = false;
    const acknowledge = () => { acknowledged = true; accept(); };
    let executionError: string | null = null;
    // Batch text paints while keeping tool events and seat boundaries in wire order.
    let pending: ExternalRoundEvent[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastPaint = 0;
    const flush = () => {
      clearTimeout(timer);
      timer = undefined;
      if (!pending.length) return;
      const events = pending;
      pending = [];
      lastPaint = Date.now();
      setMsgs(current => events.reduce(applyExternalPublicEvent, current));
    };
    try {
      await streamConvectionSSE(streamUrl(`/api/convection/session/${activeId}/speak`), { ...(msg ? { message: msg } : {}), ...(plan ? { plan } : {}) }, ev => {
        publicStreamRevision.current += 1;
        const feedback = compactionFeedbackEvent(ev);
        if (feedback !== undefined) setPublicNotice(feedback ?? '');
        setPublicCompaction(current => reduceCompactionActivity(current, ev));
        if (ev.type === 'round-start') {
          runId = typeof ev.runId === 'string' ? ev.runId : undefined;
          setActiveRound(normalizeConvectionRound(ev.round));
          setActiveRunId(runId ?? null);
        } else if (ev.type === 'input-accepted') {
          acknowledge();
        } else if (ev.type === 'usage') {
          setSessions(current => applyConvectionUsage(current, activeId, 'public', ev.usage));
        } else if (ev.type === 'model-request') {
          setSessions(current => applyConvectionModelRequest(current, activeId, 'public', ev.request));
        } else if (ev.type === 'round-result') {
          recordPublicRound(activeId, ev.status);
        } else {
          pending.push(ev);
          const wait = 80 - (Date.now() - lastPaint);
          if ((ev.type === 'token' || ev.type === 'reasoning') && wait > 0) {
            timer ??= setTimeout(flush, wait);
          } else flush();
        }
      }, ctrl.signal, undefined, {
        missingStream: translate('convection.sse.missingStream'),
        executionFailed: translate('convection.sse.executionFailed'),
        interrupted: translate('convection.sse.interrupted'),
      });
      completed = true;
    } catch (error) {
      const e = error instanceof Error ? error : new Error(String(error));
      flush();
      if (e instanceof ConvectionHttpError && e.status >= 400 && e.status < 500 && msg) {
        setMsgs(p => p.filter(m => m !== optimisticPrompt));
      }
      if (e instanceof ConvectionHttpError && e.status === 409) {
        preserveServerRound = true;
        setActiveRound(null);
        setActiveRunId(null);
        const runtime = await readConvectionRound(activeId);
        setSessions(current => restoreConvectionUsage(current, activeId, {}, runtime?.round));
        setActiveRound(runtime?.round ?? null);
        setActiveRunId(runtime?.runId ?? null);
        return;
      }
      setMsgs(p => p.map((m, i) => i === p.length - 1 && m.streaming
        ? { ...m, streaming: false, publicDeliveryUnconfirmed: true, waitingInfo: undefined }
        : m));
      stoppedRef.current = true;
      if (e.name !== 'AbortError' && !(e instanceof ClientFrameworkError && e.code === 'CONVECTION_ROUND_ABORTED')) {
        executionError = translate('convection.page.connectionInterrupted', { detail: e.message || translate('convection.page.unknownError') });
      }
    } finally {
      flush();
      publicStreamRevision.current += 1;
      if (!preserveServerRound) {
        const revision = timelineRevision.current;
        const saved = await reloadCommittedContext(activeId);
        if (!acknowledged && hasCommittedConvectionInput(saved, 'public', runId)) acknowledge();
        if (completed && !saved) setSessions(current => restoreConvectionUsage(current, activeId, {}));
        if (selectedSessionId.current === activeId && revision === timelineRevision.current) {
          if (executionError) setMsgs(current => [...current, { speaker: '系统', content: executionError!,
            timestamp: new Date().toISOString() }]);
          setActiveRound(null); setActiveRunId(null);
        }
      }
      if (!acknowledged && fromQueue) returnQueued();
      releasePending();
      abortRef.current = null;
      if (queueRef.current.has(activeId) || stoppedRef.current) bumpQueue(value => value + 1);
      refreshSessions();
    }
  };

  // 始终持有最新 handleSpeak，供 busy 落定 effect 调用（避开闭包里过期的 busy）
  speakRef.current = handleSpeak;

  // 只续发当前会议的队列。离开会议或本轮停止后，将未发送的文字退回原会议草稿。
  useEffect(() => {
    const previousRoom = queuedRoomRef.current;
    queuedRoomRef.current = activeId;
    if (previousRoom && previousRoom !== activeId) {
      if (activeId) restoreQueueToDraft(previousRoom);
      else queueRef.current.delete(previousRoom);
    }
    if (!activeId || busy || cBusy || abortRef.current || cAbortRef.current || destructivePending.current) return;
    if (stoppedRef.current) {
      stoppedRef.current = false;
      restoreQueueToDraft(activeId);
      return;
    }
    const q = queueRef.current.get(activeId);
    if (!q?.length) return;
    const next = q.shift()!;
    if (!q.length) queueRef.current.delete(activeId);
    bumpQueue(value => value + 1);
    speakRef.current(next);
  }, [activeId, busy, cBusy, queueRevision, stoppedRef, abortRef, cAbortRef,
    destructivePending, restoreQueueToDraft]);

  const handleChair = async () => {
    if (activeRound !== null || abortRef.current || cAbortRef.current || !activeId || selectedSessionId.current !== activeId) return;
    const submitted = readConvectionDrafts().get(activeId)?.chair;
    const msg = submitted?.text.trim();
    if (!msg) return;
    const accept = () => clearAcceptedConvectionDraft(activeId, 'chair', submitted);
    if (msg === '/reset' && !await approveReset('chair', activeId)) return;
    setSessions(current => beginConvectionUsage(current, activeId, 'chair'));
    setContextVerification(null);
    setActiveRound('chair'); setActiveRunId(null);
    if (msg === '/compact' || msg === '/reset' || msg === '/reset summary') {
      const ctrl = new AbortController();
      cAbortRef.current = ctrl; manualCompaction.current = 'chair';
      const startedAt = Date.now();
      let acknowledged = false;
      const started: CompactionActivity = { id: `pending-${startedAt}`, phase: 'running', operation: msg === '/reset' ? 'reset' : 'compact', startedAt, updatedAt: startedAt };
      setContextVerification(null); setChairCompaction(started);
      try {
        if (msg === '/reset') await resetConvectionChairContext(activeId, ctrl.signal);
        else await compactConvectionChairContext(activeId, ctrl.signal);
        acknowledged = true;
        accept();
        setChairCompaction(current => current ? { ...current, phase: 'completed', updatedAt: Date.now(), message: undefined } : current);
      } catch (error) { setChairCompaction(current => ({ ...(current ?? started),
        phase: 'running', updatedAt: Date.now(), message: translate(ctrl.signal.aborted
          ? 'compaction.status.checkingStop' : 'compaction.status.checkingConnection') }));
        if (!ctrl.signal.aborted) console.error('[convection] chair context request interrupted', error); }
      finally { if (msg === '/reset') destructivePending.current = false;
        cAbortRef.current = null; manualCompaction.current = null;
        const saved = await reloadCommittedContext(activeId, undefined, {
          signal: AbortSignal.timeout(5_000), isCurrent: () => selectedSessionId.current === activeId,
        });
        if (acknowledged && !saved) setSessions(current => restoreConvectionUsage(current, activeId, {}));
        if (selectedSessionId.current === activeId && (acknowledged || (saved
          && compactionActivity(saved.chairCompactionProgress)?.phase !== 'running'))) {
          if (!acknowledged && !compactionActivity(saved?.chairCompactionProgress)) {
            setChairCompaction({ ...started, phase: 'failed', updatedAt: Date.now(),
              message: translate('compaction.status.unconfirmed') });
          }
          setActiveRound(null);
        }
        else if (selectedSessionId.current === activeId) setContextVerification({ sessionId: activeId, round: 'chair', started }); }
      return;
    }
    const ctrl = new AbortController();
    cAbortRef.current = ctrl;
    const prompt = { role: 'user', content: msg, timestamp: new Date().toISOString() };
    const reply = { role: 'assistant', content: '', streaming: true, timestamp: new Date().toISOString() };
    let preserveServerRound = false;
    let completed = false;
    let runId: string | undefined;
    let acknowledged = false;
    const acknowledge = () => { acknowledged = true; accept(); };
    let executionError: string | null = null;
    try {
      setCMsgs(prev => [...prev, prompt, reply]);
      await streamConvectionSSE(streamUrl(`/api/convection/session/${activeId}/chair`), { message: msg }, ev => {
        const revision = ++chairStreamRevision.current;
        const feedback = compactionFeedbackEvent(ev);
        if (feedback !== undefined) setChairNotice(feedback ?? '');
        setChairCompaction(current => reduceCompactionActivity(current, ev));
        if (ev.type === 'compact-done') void reloadCommittedContext(activeId, { round: 'chair', revision });
        if (ev.type === 'round-start') {
          runId = typeof ev.runId === 'string' ? ev.runId : undefined;
          setActiveRound(normalizeConvectionRound(ev.round));
          setActiveRunId(runId ?? null);
        } else if (ev.type === 'input-accepted') {
          acknowledge();
        } else if (ev.type === 'usage') {
          setSessions(current => applyConvectionUsage(current, activeId, 'chair', ev.usage));
        } else if (ev.type === 'model-request') {
          setSessions(current => applyConvectionModelRequest(current, activeId, 'chair', ev.request));
        } else if (ev.type !== 'round-result') {
          setCMsgs(current => applyExternalChairEvent(current, ev));
        }
      }, ctrl.signal, undefined, {
        missingStream: translate('convection.sse.missingStream'),
        executionFailed: translate('convection.sse.executionFailed'),
        interrupted: translate('convection.sse.interrupted'),
      });
      completed = true;
    } catch (error) {
      const e = error instanceof Error ? error : new Error(String(error));
      if (e instanceof ConvectionHttpError && e.status >= 400 && e.status < 500) {
        setCMsgs(p => p.filter(m => m !== prompt && m !== reply));
      }
      if (e instanceof ConvectionHttpError && e.status === 409) {
        preserveServerRound = true;
        setActiveRound(null);
        setActiveRunId(null);
        const runtime = await readConvectionRound(activeId);
        setSessions(current => restoreConvectionUsage(current, activeId, {}, runtime?.round));
        setActiveRound(runtime?.round ?? null);
        setActiveRunId(runtime?.runId ?? null);
        return;
      }
      setCMsgs(p => p.map((m, i) => i === p.length - 1 && m.streaming
        ? {
            ...m,
            content: e.name === 'AbortError' ? m.content : (m.content || translate('convection.page.requestFailed', { detail: e.message || translate('convection.page.unknownError') })),
            streaming: false,
            waitingInfo: undefined,
          }
        : m));
      if (e.name !== 'AbortError') executionError = translate('convection.page.requestFailed', {
        detail: e.message || translate('convection.page.unknownError') });
    } finally {
      chairStreamRevision.current += 1;
      if (!preserveServerRound) {
        const revision = timelineRevision.current;
        const saved = await reloadCommittedContext(activeId);
        if (!acknowledged && hasCommittedConvectionInput(saved, 'chair', runId)) acknowledge();
        if (completed && !saved) setSessions(current => restoreConvectionUsage(current, activeId, {}));
        if (selectedSessionId.current === activeId && revision === timelineRevision.current) {
          if (executionError) setCMsgs(current => [...current, { role: 'assistant', content: executionError!,
            timestamp: new Date().toISOString() }]);
          setActiveRound(null); setActiveRunId(null);
        }
      }
      cAbortRef.current = null;
    }
  };

  const runCommand = (command: '/compact' | '/reset') => {
    if (!busy && !cBusy) return handleSpeak(command, undefined, true);
  };
  return {
    runCommand, convRef, inputRef, cInputRef, queue, input,
    setInput, cInput, setCInput, handleSpeak, handleChair, composerDrafts, publicDraftPending,
    removeQueuedMsg,
  };
}

function resizeComposer(input: HTMLTextAreaElement | null, text: string): void {
  if (!input) return;
  input.style.removeProperty('height');
  if (text) input.style.height = Math.min(input.scrollHeight, 200) + 'px';
}
