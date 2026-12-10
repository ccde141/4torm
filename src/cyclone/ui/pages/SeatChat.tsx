import { CycloneMessageTime } from './CycloneMessageTime';
import { formatCurrentInput, formatModelUsage, mergeModelUsage, type ModelUsageProgress, type CurrentInputEstimate } from '../../../lib/model-usage';
import { CompactionStatus } from '../../../components/common/CompactionStatus';
import { compactionActivity } from '../../../components/common/compaction-activity';
import { visibleCycloneCompaction } from './cyclone-compaction-activity';
import { useCycloneContextOperation } from './useCycloneContextOperation';
/**
 * 气旋工位私聊面板 —— 复用季风渲染原子，对齐季风会话视觉
 *
 * 渲染：季风 ToolCallMessage / DelegateCard / AskCard + 气旋 ContactCard + renderTextWithCode。
 * 流式：运行态不在本组件，存于 CyclonePage 级 useSeatStreamRunners 注册表（按 seatId 索引）。
 *       本组件只订阅自身 seatId、读 runner.live 缓冲渲染。切走/重挂不掐流、不丢内容。
 * 重载：从 /status 取 ContextMessage[]，contextToDisplay 配对成块，不丢内容。
 * ask：渲染季风 AskCard（选项按钮+自由输入），回复走 resume 端点续跑挂起循环。
 */

import { backendFetch } from '../../../lib/backend-client';
import { useState, useEffect, useLayoutEffect, useMemo, useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useLocale } from '../../../i18n/LocaleContext';
import { renderTextWithCode } from '../../../engine/markdown';
import { useConfirm } from '../../../components/common/ConfirmDialog';
import { CompactionNotice } from '../../../components/common/CompactionNotice';
import { CompactionHistory } from '../../../components/common/CompactionHistory';
import { visibleCompactionFeedback, type StoredCompactionFeedback } from '../../../components/common/compaction-feedback';
import AskCard from '../../../components/chat/AskCard';
import QueuedChips, { MAX_QUEUE } from '../../../components/chat/QueuedChips';
import TaskBoardDrawer, { RAIL_W } from '../../../components/chat/TaskBoardDrawer';
import { useTaskboardObservations } from '../../../components/chat/useTaskboardObservations';
import {
  loadSeatTaskboard, saveSeatTaskboard, TaskboardConflictError, type TaskBoard,
} from '../../../utils/taskboard';
import type { DisplayMessage } from './messageDisplay';
import type { SeatStreamRunners } from './useSeatStreamRunners';
import { useDroppedPathInput } from '../../../lib/useDroppedPathInput';
import CycloneStreamFeedback from './CycloneStreamFeedback';
import SeatDispatchActivity from './SeatDispatchActivity';
import { selectOrphanedSeatDispatches, type CycloneDispatch } from './dispatch-timeline';
import {
  dispatchesRequiringSeatReload,
  findActiveSeatDispatch,
  hasStoredDispatchInput,
  seatReceiptsRequiringReload,
} from './seat-dispatch-activity';
import { SeatDispatchReceipt, SeatOutboundDispatch } from './SeatDispatchCard';
import { useSmartChatScroll } from './useSmartChatScroll';
import { buildSeatDisplayHistory, hasUnansweredAsk } from './cyclone-reply-sequence';
import { seatHistoryBeforeLive } from './seat-live-history';
import SeatTurnCard from './SeatTurnCard';
import { useCycloneMessageEntrance } from './useCycloneMessageEntrance';
import { createLiveSeatTurn, hasSeatQuestion, projectSeatTimeline, seatReplyId } from './seat-turn-projection';
import { projectSeatDisplayHistory, type SeatDisplayHistory } from './seat-display-history';
import { useSeatExternalActivity } from './useSeatExternalActivity';
import { usePrivateChatActivity } from './usePrivateChatActivity';
import { projectPrivateChatLive } from './private-chat-live';
import { abortCycloneExecution } from './cyclone-execution-client';
import { subscribeCycloneChanges } from './cyclone-change-client';
import { createSeatHistoryRefresher } from './seat-history-refresh';
import { formatCycloneUsage, useCycloneUsage, type CycloneUsage } from './cyclone-token-usage';
import {
  deleteCyclonePrivateMessage,
  editCyclonePrivateMessage,
  resetCyclonePrivateContext,
  compactCyclonePrivateContext,
  type CyclonePrivateTarget,
} from './cyclone-control-client';
import { loadSupervisorTaskboard, saveSupervisorTaskboard, supervisorBase,
  reconcileSupervisorTaskboard, supervisorStreamKey } from './supervisor-client';
import { ContactActivityScope } from './ContactActivityScope';
import CycloneConversationHeader, { CycloneTokenBadge } from './CycloneConversationHeader';
import { CycloneComposerFields } from './CycloneComposerFields';
import { CycloneReadingViewport } from './CycloneReadingViewport';
import { useCycloneComposerDraft, type CycloneComposerDrafts, type CycloneDraftSubmission,
  type CycloneDraftTarget } from './cyclone-composer-drafts';
import { settleRoomRun } from './settle-room-run';

interface SeatStatus {
  displayHistory?: SeatDisplayHistory;
  id: string; title: string;
  scope?: string;
  messages: { role: string; content: string; toolCalls?: any[]; toolCallId?: string }[];
  pending?: { question: string; options?: string[] };
  updatedAt?: string;
  tokenUsage?: CycloneUsage;
  modelUsage?: ModelUsageProgress;
  currentInput?: CurrentInputEstimate;
  compactionNotice?: StoredCompactionFeedback;
  compaction?: unknown;
}

export default function SeatChat({ workshopId, seatId, runners, drafts, dispatches = [], onReloaded,
  chairBase, chairRoomId, active = false, tokenContainer }: {
  workshopId: string; seatId: string; runners: SeatStreamRunners; drafts: CycloneComposerDrafts; onReloaded?: () => void;
  dispatches?: CycloneDispatch[];
  /** 会议助理模式下覆盖端点前缀（如 /api/cyclone/workshop/{wid}/room/{rid}/chair）。普通工位不传。 */
  chairBase?: string;
  chairRoomId?: string;
  /** 当前工作室页是否可见。仅用于桌面拖拽路径接收，会议助理实例（chairBase 存在）始终不接收。 */
  active?: boolean;
  /** An existing parent identity bar can host the live count without a second header. */
  tokenContainer?: HTMLElement | null;
}) {
  const { t, locale } = useLocale();
  const isChair = seatId.startsWith('__chair__');
  const isSupervisor = seatId === supervisorStreamKey(workshopId);
  const base = isSupervisor ? supervisorBase(workshopId) : isChair ? chairBase!
    : `/api/cyclone/workshop/${workshopId}/seat/${seatId}`;
  const activityTargetId = isSupervisor ? 'supervisor' : isChair
    ? (chairRoomId ?? seatId.slice('__chair__:'.length)) : seatId;
  const draftTarget: CycloneDraftTarget = isSupervisor ? 'supervisor' : isChair ? `chair:${activityTargetId}` : `seat:${seatId}`;
  const { draft, input, setInput } = useCycloneComposerDraft(drafts, workshopId, draftTarget);
  const tRef = useRef(t);
  tRef.current = t;
  const confirm = useConfirm();
  const [seat, setSeat] = useState<SeatStatus | null>(null);
  const [history, setHistory] = useState<DisplayMessage[]>([]);
  const [editingMessageIndex, setEditingMessageIndex] = useState<number | null>(null);
  const [editMessageContent, setEditMessageContent] = useState('');
  const optimisticSequence = useRef(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** 订阅 tick：runner 每次 notify 自增，触发本组件重渲染读取最新 live 缓冲 */
  const [, forceTick] = useState(0);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const onReloadedRef = useRef(onReloaded);
  const revisionRef = useRef('');
  const reloadSeq = useRef(0);
  const settlingPrivateRun = useRef('');
  onReloadedRef.current = onReloaded;
  // 桌面端：拖入文件 → 路径进工位主对话框；会议助理实例(chairBase)始终绕开
  useDroppedPathInput(setInput, inputRef, active && !chairBase);
  useEffect(() => { if (!input) inputRef.current?.style.removeProperty('height'); }, [input]);
  const privateTarget: CyclonePrivateTarget = isSupervisor ? { kind: 'supervisor' } : isChair
    ? { kind: 'chair', roomId: chairRoomId ?? seatId.slice('__chair__:'.length) }
    : { kind: 'seat', seatId };
  const runner = runners.getRunner(seatId);
  const submittingDraft = !!draft && runner?.pendingDraft?.draft === draft;
  // Keep the same React row when a locally sent input is acknowledged and saved.
  const localKeys = useMemo(() => new Map<string, string>(), [workshopId, seatId]);
  const pendingInput = runner?.pendingUser;
  const acceptedId = pendingInput?.inputMessageId;
  const draftId = pendingInput?.id;
  useLayoutEffect(() => {
    if (acceptedId && draftId) localKeys.set(acceptedId, draftId);
  }, [acceptedId, draftId, localKeys]);
  function rowKey(id: string) {
    const reply = id.startsWith('reply/');
    const inputId = reply ? id.slice('reply/'.length) : id;
    const local = inputId === acceptedId ? draftId : localKeys.get(inputId);
    return local ? (reply ? 'reply/' + local : local) : id;
  }

  const externalView = useSeatExternalActivity(workshopId, seatId, active && !isChair && !isSupervisor);
  const externalActivity = externalView.activity;
  const externalError = externalView.error;
  // 即使 done 也继续显示 live，直到 reload 完成 + clearIfDone 删除 runner，避免终答闪空
  const externalActivityId = externalActivity?.id;
  const localStreaming = !!runner?.streaming;
  const privateActivity = usePrivateChatActivity(
    workshopId, isSupervisor ? 'supervisor' : isChair ? 'chair' : 'seat', activityTargetId,
    active && !localStreaming, localStreaming, locale,
  );
  const agentActivity = privateActivity.activity;
  const clearAgentActivity = privateActivity.clearIfSettled;
  const { live, streaming, agentRunning, legacyRunning: externalRunning } = projectPrivateChatLive({
    local: runner?.live ?? null, localStreaming, agentActivity,
    agentError: privateActivity.error, legacy: externalActivity, legacyError: externalError,
    factStatus: privateActivity.fact?.status ?? null,
  });
  const queue = runners.getQueue(seatId);
  const activeDispatch = isChair || isSupervisor ? null : findActiveSeatDispatch(dispatches, seatId);
  const taskboardObservations = useTaskboardObservations('cyclone', `${workshopId}:${activityTargetId}`, streaming && !isChair);
  const dispatchStatuses = useRef(new Map<string, CycloneDispatch['status']>());
  const receiptStates = useRef(new Map<string, CycloneDispatch['receiptState']>());
  const externalStateRef = useRef('');
  const dispatchTextRef = useRef<(text: string, submission: CycloneDraftSubmission) => void>(() => {});
  const sendNext = useCallback(() => {
    if (runners.getRunner(seatId)) return;
    const text = runners.dequeue(seatId);
    if (text === null) return;
    dispatchTextRef.current(text, drafts.submitQueued(workshopId, draftTarget, text,
      () => runners.takeAllQueued(seatId)));
  }, [drafts, draftTarget, runners, seatId, workshopId]);
  const seatLiveSignal = [
    ...(live?.segments.map(segment => `${segment.content.length}:${segment.blocks.length}`) ?? []),
    live?.reasoning?.length ?? 0,
    live?.phase ?? '',
    ...dispatches.filter(item => item.sourceKind === 'seat' && item.sourceSeatId === seatId)
      .map(item => `${item.id}:${item.status}:${item.updatedAt}`),
    activeDispatch ? `${activeDispatch.id}:${activeDispatch.status}:${activeDispatch.updatedAt}` : '',
  ].join('|');
  const { scrollRef, showJumpButton, scrollToBottom } = useSmartChatScroll({
    scopeKey: seatId,
    enabled: !!seat,
    content: history,
    liveContent: seatLiveSignal,
  });
  useCycloneMessageEntrance(scrollRef, active && seat?.scope === `${workshopId}:${seatId}` ? seat.scope : null);

  // ── 任务板（工位=会话，与季风同构；会议助理无工具，不挂板） ──
  const [board, setBoard] = useState<TaskBoard | null>(null);
  const boardScope = useRef(`${workshopId}:${seatId}`);
  boardScope.current = `${workshopId}:${seatId}`;
  const [tbOpen, setTbOpen] = useState(() => { try { return localStorage.getItem('cyclone.taskboard.open') === '1'; } catch { return false; } });
  const [tbUnseen, setTbUnseen] = useState(false);
  const tbOpenRef = useRef(tbOpen);
  useEffect(() => { tbOpenRef.current = tbOpen; }, [tbOpen]);
  // 切工位时载入该工位的任务板（后端 task_board 落盘的同一文件）
  useEffect(() => {
    setTbUnseen(false);
    if (isChair || isSupervisor) { setBoard(null); return; }
    let alive = true;
    let requestId = 0;
    const refresh = (changed = false) => {
      const id = ++requestId;
      void loadSeatTaskboard(workshopId, seatId).then(current => {
        if (!alive || id !== requestId) return;
        setBoard(previous => reconcileSupervisorTaskboard(previous, current));
        if (changed && !tbOpenRef.current && current?.tasks.length) setTbUnseen(true);
      }).catch(error => { if (alive && id === requestId) setLoadError((error as Error).message); });
    };
    setBoard(null);
    refresh();
    const unsubscribe = subscribeCycloneChanges(event => {
      if (event.type === 'sync') refresh();
      else if (event.type === 'change' && event.scope === 'taskboard'
        && event.workshopId === workshopId && event.id === seatId) refresh(true);
    });
    return () => { alive = false; unsubscribe(); };
  }, [workshopId, seatId, isChair, isSupervisor]);
  // agent 通过 meta 侧通道更新板子（applyEvent 写进 live.taskboard）→ 刷新 + 收起时点亮未看
  const liveBoard = live?.taskboard;
  useEffect(() => {
    if (liveBoard !== undefined) {
      setBoard(current => isSupervisor ? reconcileSupervisorTaskboard(current, liveBoard) : liveBoard);
      if (!tbOpenRef.current && liveBoard?.tasks.length) setTbUnseen(true);
    }
  }, [liveBoard, isSupervisor]);
  const toggleTb = useCallback(() => setTbOpen(o => {
    const n = !o;
    try { localStorage.setItem('cyclone.taskboard.open', n ? '1' : '0'); } catch { /* ignore */ }
    if (n) setTbUnseen(false);
    return n;
  }), []);
  const onTbChange = useCallback((next: TaskBoard | null) => {
    const scope = `${workshopId}:${seatId}`;
    setBoard(next);
    const expectedRevision = board?.revision ?? 0;
    const request = isSupervisor ? saveSupervisorTaskboard(workshopId, next, expectedRevision)
      : saveSeatTaskboard(workshopId, seatId, next, expectedRevision);
    request
      .then(saved => {
        if (boardScope.current !== scope) return;
        setBoard(current => isSupervisor ? reconcileSupervisorTaskboard(current, saved) : saved);
      })
      .catch(error => {
        if (boardScope.current !== scope) return;
        if (error instanceof TaskboardConflictError) setBoard(current => isSupervisor
          ? reconcileSupervisorTaskboard(current, error.current) : error.current);
        console.error('[cyclone] 任务板保存失败', error);
      });
  }, [workshopId, seatId, board, isSupervisor]);

  /** 拉取工位/会议助理会话。notifyParent=true 时通知父级刷新侧栏 */
  const reload = useCallback(async (notifyParent = false): Promise<boolean> => {
    const seq = ++reloadSeq.current;
    const url = `${base}/status`;
    try {
      const r = await backendFetch(url);
      if (seq !== reloadSeq.current) return false;
      if (!r.ok) {
        const e = await r.json().catch(() => ({}));
        throw new Error(e?.error || tRef.current(isChair ? 'cyclone.seatChat.loadChairFailed'
          : 'cyclone.seatChat.loadSeatFailed', { status: r.status }));
      }
      const raw = await r.json();
      if (seq !== reloadSeq.current) return false;
      // The same status reload handles initial load, local done and external completion.
      const taskboard = isSupervisor ? await loadSupervisorTaskboard(workshopId) : undefined;
      if (seq !== reloadSeq.current) return false;
      const s: SeatStatus = isChair
        ? { id: '__chair__', title: tRef.current('cyclone.seatChat.chairTitle', { agent: raw.chairAgentId }), messages: raw.messages, displayHistory: raw.displayHistory, pending: raw.pending, tokenUsage: raw.tokenUsage, modelUsage: raw.modelUsage, currentInput: raw.currentInput, compactionNotice: raw.compactionNotice, compaction: raw.compaction }
        : raw;
      s.scope = `${workshopId}:${seatId}`;
      setLoadError(null); setSeat(s);
      if (isSupervisor) setBoard(current => reconcileSupervisorTaskboard(current, taskboard ?? null));
      setHistory(projectSeatDisplayHistory(s.messages, s.displayHistory, tRef.current('cyclone.seatChat.askFallback'), { supervisor: isSupervisor }));
      revisionRef.current = s.updatedAt || '';
      if (notifyParent) onReloadedRef.current?.();
      return true;
    } catch (error) {
      if (seq !== reloadSeq.current) return false;
      console.error(`[cyclone] ${tRef.current('cyclone.seatChat.loadFailedLog')}`, error);
      setLoadError((error as Error).message || tRef.current('cyclone.seatChat.loadFailedLog'));
      return false;
    }
  }, [workshopId, seatId, base, isChair, isSupervisor]);
  const contextOperation = useCycloneContextOperation(`${workshopId}:${seatId}`, reload);
  const storedCompaction = compactionActivity(seat?.compaction);
  const contextBusy = contextOperation.busy || (!streaming && storedCompaction?.phase === 'running');
  const busy = streaming || !!activeDispatch || contextBusy;
  const tokenUsage = useCycloneUsage(`${workshopId}:${seatId}`,
    live?.lastKnownTokenUsage ?? live?.tokenUsage,
    seat?.scope === `${workshopId}:${seatId}` ? seat.tokenUsage : undefined, busy);
  const compaction = contextOperation.busy ? contextOperation.activity
    : visibleCycloneCompaction(live?.compaction, storedCompaction, contextOperation.activity);
  const liveFeedback = streaming && compaction?.phase !== 'running' ? live?.streamFeedback : undefined;

  useEffect(() => {
    if (isChair || isSupervisor) return;
    const previous = dispatchStatuses.current;
    const settled = dispatchesRequiringSeatReload(previous, dispatches, seatId);
    const receiptReady = seatReceiptsRequiringReload(previous, dispatches, seatId);
    const delivered = dispatches.some(item => (
      item.sourceKind === 'seat'
      && item.sourceSeatId === seatId
      && item.receiptState === 'delivered'
      && receiptStates.current.get(item.id) !== 'delivered'
    ));
    for (const item of dispatches) {
      if (item.targetSeatId === seatId || (item.sourceKind === 'seat' && item.sourceSeatId === seatId)) {
        previous.set(item.id, item.status);
      }
      if (item.sourceKind === 'seat' && item.sourceSeatId === seatId) {
        receiptStates.current.set(item.id, item.receiptState);
      }
    }
    if (settled.length === 0 && !delivered && !receiptReady) return;
    void reload(true).then(loaded => {
      if (!loaded || settled.length === 0) return;
      if (findActiveSeatDispatch(dispatches, seatId)) return;
      sendNext();
    });
  }, [dispatches, isChair, isSupervisor, reload, seatId, sendNext]);

  // 挂载：标回前台 + 订阅 runner 通知 + 首次拉历史
  useEffect(() => {
    revisionRef.current = '';
    runners.foreground(seatId);
    const unsub = runners.subscribe(seatId, () => forceTick(t => t + 1));
    void reload();
    return () => { reloadSeq.current += 1; unsub(); };
  }, [seatId, runners, reload]);

  // 外部 Agent/人工修改通过共享变更流唤醒；断线时仍每 2 秒核对权威版本。
  useEffect(() => {
    if (!active || streaming || isChair) return;
    const refresher = createSeatHistoryRefresher(workshopId, activityTargetId, async () => {
      const response = await backendFetch(`${base}/revision`);
      if (!response.ok) throw new Error(`工位历史版本读取失败 (${response.status})`);
      const revision = await response.json() as { updatedAt?: string };
      return revision.updatedAt || null;
    }, () => revisionRef.current, () => reload());
    let observed: Promise<void> | null = null;
    const observe = (request: Promise<void>) => {
      if (request === observed) return;
      observed = request;
      void request.catch(error => console.error('[cyclone] 工位历史版本检查失败', error))
        .finally(() => { if (observed === request) observed = null; });
    };
    const unsubscribe = subscribeCycloneChanges(event => observe(refresher.wake(event)));
    if (revisionRef.current) observe(refresher.poll());
    const timer = window.setInterval(() => observe(refresher.poll()), 2_000);
    return () => { refresher.stop(); unsubscribe(); window.clearInterval(timer); };
  }, [active, activityTargetId, base, isChair, reload, streaming, workshopId]);

  // Contact / 入会摘要由其他界面发起：开始时刷新入站消息，结束时刷新最终结果并继续排队输入。
  useEffect(() => {
    if (!externalActivityId || externalError) return;
    const state = `${externalActivityId}:${externalRunning ? 'running' : 'done'}`;
    if (externalStateRef.current === state) return;
    externalStateRef.current = state;
    void reload(!externalRunning).then(loaded => {
      if (loaded && !externalRunning) sendNext();
    });
  }, [externalActivityId, externalError, externalRunning, reload, sendNext]);

  useEffect(() => {
    if (!active || !agentActivity || agentActivity.running || settlingPrivateRun.current === agentActivity.runId) return;
    const runId = agentActivity.runId;
    settlingPrivateRun.current = runId;
    void reload(true).then(loaded => {
      if (!loaded) return;
      clearAgentActivity(runId);
      sendNext();
    }).finally(() => { if (settlingPrivateRun.current === runId) settlingPrivateRun.current = ''; });
  }, [active, agentActivity, clearAgentActivity, reload, sendNext]);

  // runner 结束后：reload 落库历史，再清出 runner 释放 live 缓冲
  const doneRunner = runner?.done ? runner : null;
  const doneSeatId = doneRunner ? seatId : null;
  useEffect(() => {
    if (!doneSeatId || !doneRunner) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = async () => {
      const result = await settleRoomRun(doneRunner, {
        reload: () => reload(true), current: () => cancelled ? undefined : runners.getRunner(doneSeatId),
        finish: () => {
          runners.clearIfDone(doneSeatId);
          if (doneRunner.userStopped) {
            const items = runners.takeAllQueued(doneSeatId);
            if (items.length) setInput(current => [...items, current].filter(text => text.trim()).join('\n'));
          } else sendNext();
          forceTick(t => t + 1);
        },
      });
      if (result === 'retry' && !cancelled) timer = setTimeout(() => void settle(), 1_500);
    };
    void settle();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [doneRunner, doneSeatId, reload, runners, sendNext, setInput]);

  /** 统一发送：chat（新消息）/ resume（回答挂起的 ask） */
  function run(action: 'chat' | 'resume', text: string, submission?: CycloneDraftSubmission) {
    // 读 registry 实时态而非组件闭包 streaming —— 出队续发时本轮 runner 已被 clearIfDone 删除，可继续
    if (runners.getRunner(seatId)?.streaming) { submission?.reject?.(); return; }
    let optimisticUser: DisplayMessage | null = null;
    if (action === 'chat') {
      optimisticUser = { id: `u-${seatId}-${++optimisticSequence.current}`, role: 'user', content: text, timestamp: new Date().toISOString() };
    } else if (seat?.pending) {
      const p = seat.pending;
      const question = history.findLast(message => message.blocks?.some(block => block.kind === 'ask'
        && !block.answered && block.question === p.question));
      optimisticUser = { id: `ask-${seatId}-${++optimisticSequence.current}`, role: 'assistant', content: '',
        replyToQuestionMessageId: question?.id,
        blocks: [{ kind: 'ask', question: p.question, options: p.options, answered: true, reply: text }] };
    }
    runners.startStream({
      workshopId, seatId, action, text, optimisticUser, submission,
      pathOverride: isChair || isSupervisor ? `${base}/${action}` : undefined,
    });
  }

  async function resetContext(mode: 'clear' | 'summary', submission?: CycloneDraftSubmission) {
    // The request ref inside run is the context-operation gate; React's last busy render may lag queue handoff.
    if (streaming || activeDispatch) { submission?.reject?.(); return; }
    const label = isSupervisor ? (locale === 'en-US' ? 'supervisor conversation' : '主管会话')
      : t(isChair ? 'cyclone.seatChat.chairScope' : 'cyclone.seatChat.seatScope');
    const action = t(mode === 'summary' ? 'cyclone.seatChat.resetSummary' : 'cyclone.seatChat.resetClear');
    if (mode === 'clear' && !(await confirm({
      title: t('cyclone.seatChat.resetTitle', { action, scope: label }),
      message: t('cyclone.seatChat.resetMessage'),
      confirmText: t('cyclone.seatChat.confirmClear'), danger: true,
    }))) { submission?.reject?.(); return; }
    const result = await contextOperation.run(mode === 'summary' ? 'compact' : 'reset', signal => mode === 'summary'
      ? compactCyclonePrivateContext(workshopId, privateTarget, signal)
      : resetCyclonePrivateContext(workshopId, privateTarget, mode, false, signal), submission?.accept);
    if (result === 'completed') {
      sendNext();
    } else {
      submission?.reject?.();
      if (result === 'stopped') {
        const items = runners.takeAllQueued(seatId);
        if (items.length) setInput(current => [...items, current].filter(item => item.trim()).join('\n'));
      }
    }
  }

  function startEditMessage(message: DisplayMessage) {
    if (message.sourceIndex === undefined) return;
    setEditingMessageIndex(message.sourceIndex);
    setEditMessageContent(message.content);
  }

  function cancelEditMessage() {
    setEditingMessageIndex(null);
    setEditMessageContent('');
  }

  async function saveEditMessage() {
    if (editingMessageIndex === null) return;
    try {
      await editCyclonePrivateMessage(
        workshopId, privateTarget, editingMessageIndex, editMessageContent,
      );
    } catch (error) { alert((error as Error).message || t('cyclone.seatChat.editFailed')); return; }
    cancelEditMessage();
    await reload(true);
  }

  async function deleteMessage(message: DisplayMessage) {
    if (message.sourceIndex === undefined) return;
    if (!(await confirm({ title: t('cyclone.seatChat.deleteTitle'), message: t('cyclone.seatChat.deleteMessage'), confirmText: t('common.delete'), danger: true }))) return;
    try {
      await deleteCyclonePrivateMessage(workshopId, privateTarget, message.sourceIndex);
    } catch (error) { alert((error as Error).message || t('cyclone.seatChat.deleteFailed')); return; }
    if (editingMessageIndex === message.sourceIndex) cancelEditMessage();
    await reload(true);
  }

  /** 实际派发一条文本：slash 指令优先，否则发起 chat 流。出队续发与即时发送共用。 */
  function dispatchText(text: string, submission?: CycloneDraftSubmission) {
    if (text === '/reset' || text === '/reset clear') { resetContext('clear', submission); return; }
    if (text === '/compact' || text === '/reset summary') { resetContext('summary', submission); return; }
    run(pending ? 'resume' : 'chat', text, submission);
  }
  dispatchTextRef.current = dispatchText;

  function sendInput() {
    if (contextBusy || !draft || runners.getRunner(seatId)?.pendingDraft?.draft === draft) return;
    const text = input.trim();
    if (!text) return;
    const submission = drafts.submit(workshopId, draftTarget, draft, () => runners.takeAllQueued(seatId));
    if (busy) {                            // 前台流或后台派发运行期：入队，不撞工位锁
      if (runners.enqueue(seatId, text)) submission.accept();
      return;
    }
    contextOperation.clear();
    dispatchText(text, submission);
  }

  function stop() {
    if (contextOperation.busy) { contextOperation.cancel(); return; }
    if (localStreaming) { runners.abortSeat(seatId); return; }
    const execution = privateActivity.activity ?? privateActivity.fact;
    if (execution?.runId) {
      void abortCycloneExecution(execution.operationId, execution.runId)
        .catch(error => alert((error as Error).message));
    }
  }

  if (!seat) {
    if (loadError) return <div style={{ opacity: .65, margin: 'auto', padding: 'var(--space-4)', textAlign: 'center', color: 'var(--color-danger)' }}>{loadError}</div>;
    return <div style={{ opacity: .5, margin: 'auto' }}>{isSupervisor ? (locale === 'en-US' ? 'Loading conversation…' : '正在读取会话…')
      : seatId.startsWith('__chair__') ? t('cyclone.seatChat.loadingChair') : t('cyclone.seatChat.loadingSeat')}</div>;
  }
  // 挂起态：若历史尚未包含 AskCard，才使用 seat.pending 兼容旧数据。
  const pending = !busy ? seat.pending : undefined;
  const externalOptimistic: DisplayMessage | null = privateActivity.activity
    && (!isSupervisor || privateActivity.activity.message.trim()) ? {
    id: `external-${privateActivity.activity.runId}`, role: 'user',
    inputMessageId: privateActivity.activity.runId,
    timestamp: privateActivity.activity.timestamp,
    content: privateActivity.activity.message,
  } : null;
  const optimistic = localStreaming ? runner?.pendingUser ?? null
    : externalOptimistic ?? runner?.pendingUser ?? null;
  const visibleHistory = seatHistoryBeforeLive(buildSeatDisplayHistory(history, optimistic), optimistic,
    !!live && ((!!runner && live === runner.live) || (!!agentActivity && !privateActivity.error && !agentActivity.incomplete)));
  const timeline = projectSeatTimeline(visibleHistory);
  const orphanedDispatches = isChair || isSupervisor ? [] : selectOrphanedSeatDispatches(
    dispatches, seatId, [...visibleHistory, ...(live?.segments ?? [])],
  );
  const modelUsage = mergeModelUsage(seat?.scope === `${workshopId}:${seatId}` ? seat.modelUsage : undefined, live?.modelUsage);
  const token = formatCurrentInput(seat?.scope === `${workshopId}:${seatId}` ? seat.currentInput : undefined, locale, modelUsage)
    ?? formatModelUsage(modelUsage, locale, tokenUsage)
    ?? formatCycloneUsage(tokenUsage, locale);

  const rows = timeline.map(item => item.kind === 'message' ? <DisplayRow
    key={rowKey(item.message.inputMessageId ?? item.message.id)} msg={item.message}
    editing={editingMessageIndex === item.message.sourceIndex}
    editContent={editMessageContent} onEditContent={setEditMessageContent}
    onStartEdit={() => startEditMessage(item.message)} onSaveEdit={saveEditMessage}
    onCancelEdit={cancelEditMessage} onDelete={() => deleteMessage(item.message)}
  /> : <SeatTurnCard key={rowKey(item.turn.id)} turn={item.turn} dispatches={dispatches}
    mediaScope={{ feature: 'cyclone', workshopId, kind: isSupervisor ? 'supervisor' : isChair ? 'chair' : 'seat', targetId: activityTargetId }}
    editing={editingMessageIndex === item.turn.actionMessage?.sourceIndex}
    editContent={editMessageContent} onEditContent={setEditMessageContent}
    onStartEdit={startEditMessage} onSaveEdit={saveEditMessage} onCancelEdit={cancelEditMessage}
    onDelete={deleteMessage} onAskReply={answer => run('resume', answer)} />);
  rows.push(...orphanedDispatches.map(item => <SeatOutboundDispatch key={item.id} item={item} />));
  if (activeDispatch) rows.push(<SeatDispatchActivity key={`active/${activeDispatch.id}`} item={activeDispatch}
    showInput={!hasStoredDispatchInput(visibleHistory, activeDispatch.id)} />);
  if (live) {
    const inputIndex = visibleHistory.findLastIndex(message => message.role !== 'assistant');
    const precedingQuestion = visibleHistory.slice(inputIndex + 1).findLast(hasSeatQuestion);
    const replyId = seatReplyId(visibleHistory[inputIndex], precedingQuestion?.id);
    const last = timeline.at(-1);
    const continuation = last?.kind === 'turn' && last.turn.id === replyId;
    rows.push(<SeatTurnCard turn={createLiveSeatTurn(live.segments, live.reasoning)}
      key={continuation ? `continued/${rowKey(replyId)}` : rowKey(replyId)} arrivalId={replyId}
      mediaScope={{ feature: 'cyclone', workshopId, kind: isSupervisor ? 'supervisor' : isChair ? 'chair' : 'seat', targetId: activityTargetId }}
      dispatches={dispatches} streaming={streaming} streamFeedback={liveFeedback}
      onAskReply={answer => run('resume', answer)} />);
  }

  return (
    <ContactActivityScope workshopId={workshopId} targetId={seatId} active={active}>
    <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', height: '100%', position: 'relative' }}>
      {tokenContainer === undefined ? <CycloneConversationHeader title={seat.title} token={token}
        endInset={isChair ? 0 : RAIL_W} />
        : tokenContainer && createPortal(<CycloneTokenBadge token={token} />, tokenContainer)}
      {privateActivity.error && <div role="status" className="agent-detail__error">
        {privateActivity.error}</div>}
      {externalError && <div role="status" className="agent-detail__error">{externalError}</div>}
      {loadError && <div role="status" className="agent-detail__error">{loadError}</div>}
      {privateActivity.fact && ['failed', 'crashed'].includes(privateActivity.fact.status) && (
        <div role="alert" className="agent-detail__error">
          {privateActivity.fact.errorMessage || t('cyclone.tabs.failed')}
        </div>
      )}
      {/* 有任务板且收起时：让出竖条宽度，滚动条落在竖条左侧可点可拖；展开态抽屉浮层覆盖，无需让位 */}
      <CycloneReadingViewport insideDrawer={isChair} style={{ position: 'relative', flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', marginRight: (!isChair && !tbOpen) ? RAIL_W : 0 }}>
      <div className="chat__messages cyclone-transcript" ref={scrollRef} style={{ flex: 1, overflowY: 'auto', paddingInline: 'var(--space-4)', ...(!isChair && tbOpen ? { paddingRight: 'calc(var(--space-4) + 30px)' } : {}) }}>
        <CompactionNotice message={visibleCompactionFeedback(live?.compactionNotice, seat.compactionNotice)} />
        {rows}
        {pending && !runner && !hasUnansweredAsk(visibleHistory) && (
          <AskCard question={pending.question} options={pending.options} answered={false} onReply={(a) => run('resume', a)} />
        )}
      </div>
      {showJumpButton && (
        <button className="chat__jump-bottom" onClick={() => scrollToBottom('smooth')}
          aria-label={t('cyclone.seatChat.jumpBottom')} title={t('cyclone.seatChat.jumpLatest')}>↓</button>
      )}
      </CycloneReadingViewport>

      <div className="chat__input-area cyclone-composer conversation-composer-surface">
        <CompactionStatus activity={compaction} />
        <CycloneStreamFeedback label={!liveFeedback && externalRunning && compaction?.phase !== 'running' ? externalActivity?.label : undefined} floating />
        <QueuedChips items={queue} onRemove={i => runners.removeQueued(seatId, i)} />
        <CycloneComposerFields inputRef={inputRef} input={input} onInput={setInput} onSend={sendInput} onCommand={dispatchText} busy={busy} allowFiles={!isChair}
            placeholder={busy ? t('cyclone.seatChat.busyPlaceholder') : pending ? t('cyclone.seatChat.pendingPlaceholder')
              : isSupervisor ? (locale === 'en-US' ? 'Say something to the supervisor…' : '对主管说点什么…') : t('cyclone.seatChat.placeholder')}
            label={isSupervisor ? (locale === 'en-US' ? 'Supervisor message' : '主管消息') : t('cyclone.seatChat.inputLabel')}>
          {submit => busy ? (
            <>
              <button className="chat__send-btn" onClick={submit}
                disabled={contextBusy || submittingDraft || !input.trim() || queue.length >= MAX_QUEUE}
                title={queue.length >= MAX_QUEUE ? t('cyclone.composer.queueFull') : t('cyclone.composer.enqueue')}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="22" y1="2" x2="11" y2="13" /><polygon points="22 2 15 22 11 13 2 9 22 2" /></svg>
              </button>
              {(contextOperation.busy || localStreaming || agentRunning || privateActivity.fact?.status === 'running') && (
                <button className="chat__stop-btn" onClick={stop} title={t('cyclone.composer.stop')}>
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="1" /></svg>
                </button>
              )}
            </>
          ) : (
            <button className="chat__send-btn" onClick={submit} disabled={!input.trim()} title={pending ? t('cyclone.seatChat.answer') : t('cyclone.composer.send')}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="22" y1="2" x2="11" y2="13" /><polygon points="22 2 15 22 11 13 2 9 22 2" /></svg>
            </button>
          )}
        </CycloneComposerFields>
      </div>
      {/* 任务板挂在整列层：竖条/抽屉贯穿全高，输入栏 z-index 高于抽屉→展开也不挡发送按钮（与季风同构） */}
      {!isChair && <TaskBoardDrawer board={board} onChange={onTbChange} expanded={tbOpen} onToggle={toggleTb} glow={tbUnseen} observations={taskboardObservations} observationScope="cyclone" observationOwnerId={`${workshopId}:${activityTargetId}`} />}
    </div>
    </ContactActivityScope>
  );
}

/** 单条已落库展示消息 */
function DisplayRow({ msg, editing, editContent, onEditContent, onStartEdit, onSaveEdit, onCancelEdit, onDelete }: {
  msg: DisplayMessage;
  editing: boolean;
  editContent: string;
  onEditContent: (value: string) => void;
  onStartEdit: () => void;
  onSaveEdit: () => void;
  onCancelEdit: () => void;
  onDelete: () => void;
}) {
  const { t, locale } = useLocale();
  if (msg.kind === 'dispatch-receipt') {
    return <SeatDispatchReceipt content={msg.content} id={msg.id} />;
  }
  if (editing) {
    return (
      <div data-cyclone-message={msg.dispatchId ? `dispatch-input/${msg.dispatchId}` : msg.inputMessageId ?? msg.id} className={`chat__message chat__message--${msg.role === 'user' ? 'user' : 'assistant'}`}>
        <div className="chat__avatar">{msg.kind === 'supervisor-information' ? '↗'
          : msg.role === 'user' ? t('chat.you') : msg.role === 'system' ? t('cyclone.roomFeed.archiveAvatar') : 'AI'}</div>
        <div className="chat__bubble chat__bubble--editing">
          <textarea className="chat__edit-textarea" value={editContent} onChange={e => onEditContent(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') onCancelEdit(); if (e.key === 'Enter' && e.ctrlKey) onSaveEdit(); }} rows={4} autoFocus />
          <div className="chat__edit-actions"><button onClick={onSaveEdit}>{t('common.save')}</button><button onClick={onCancelEdit}>{t('common.cancel')}</button></div>
        </div>
      </div>
    );
  }
  const actions = msg.sourceIndex === undefined ? null : (
    <div className="chat__bubble-actions">
      <button className="chat__msg-action-btn" title={t('common.edit')} aria-label={t('chat.editMessage')} onClick={onStartEdit}>✏</button>
      <button className="chat__msg-action-btn chat__msg-action-btn--danger" title={t('common.delete')} aria-label={t('chat.deleteMessage')} onClick={onDelete}>🗑</button>
    </div>
  );
  if (msg.kind === 'supervisor-information') {
    return <div data-cyclone-message={msg.id} className="chat__message chat__message--assistant">
      <div className="chat__avatar">↗</div>
      <div className="chat__bubble">
        <div className="conv__speaker-label">{msg.sourceTitle
          ? `${msg.sourceTitle} · ${locale === 'en-US' ? 'Incoming information' : '协作来信'}`
          : locale === 'en-US' ? 'Incoming workshop information' : '工作室协作来信'}</div>
        <div className="md-bubble">{renderTextWithCode(msg.content, msg.id)}</div>{actions}
      </div>
    </div>;
  }
  if (msg.role === 'user') {
    return (
      <div data-cyclone-message={msg.dispatchId ? `dispatch-input/${msg.dispatchId}` : msg.inputMessageId ?? msg.id} className="chat__message chat__message--user">
        <div className="chat__avatar">{t('chat.you')}</div>
        <div className="chat__bubble"><div className="md-bubble">{renderTextWithCode(msg.content, msg.id)}</div><CycloneMessageTime timestamp={msg.timestamp} />{actions}</div>
      </div>
    );
  }
  if (msg.role === 'system') {
    return <CompactionHistory data-cyclone-message={msg.id} content={msg.content} handoff={!!msg.compactionId}>{actions}</CompactionHistory>;
  }
  return null;
}
