import { countPlanSeats, createRunPlan, type ConvectionRunPlan, type ConvectionRunPlanInput } from '../domain/run-plan.js';
import type { ConvectionSessionData } from '../infrastructure/session-store.js';
import type { ConvectionRoomActivity, ConvectionRoundEndStatus, ConvectionRoundExecutionPort, ConvectionRoundKind } from '../domain/session-snapshot.js';
import type { ConvectionEventSink, ConvectionRoundExecutor } from './round-executor.js';
import type { ConvectionCommands, BeginConvectionRoundReceipt } from './round-commands.js';
import type { ConvectionSessionService } from './session-service.js';
import { frameworkError } from '../../../engine/shared/framework-error.js';
import type { LiveDiscussionView } from './discussion-service.js';
import type { ConvectionStreamEvent } from '../execution/stream-events.js';
import type { ConvectionConferenceFeed } from './conference-feed.js';
import { ConvectionPreparedRound, type PreparedConvectionRound } from './prepared-round.js';
export type { PreparedConvectionRound } from './prepared-round.js';

export interface StartDiscussionRoundInput {
  sessionId: string;
  round: ConvectionRoundKind;
  message?: string;
  plan?: ConvectionRunPlanInput;
}

export class ConvectionRoundService {
  private readonly active = new Map<string, ConvectionPreparedRound>();
  private readonly preparing = new Set<Promise<PreparedConvectionRound>>();
  private closing = false;
  private terminalFailure: unknown;
  private readonly live = new Map<string, LiveDiscussionView & { pauseAfterCurrent?: boolean }>();

  constructor(
    private readonly sessions: ConvectionSessionService,
    private readonly commands: ConvectionCommands,
    private readonly rounds: ConvectionRoundExecutionPort,
    private readonly executor: ConvectionRoundExecutor,
    private readonly feed?: ConvectionConferenceFeed,
  ) {}

  async start(input: StartDiscussionRoundInput): Promise<BeginConvectionRoundReceipt> {
    const prepared = await this.prepare(input);
    if (this.closing) { await prepared.dispose(); this.assertOpen(); }
    void prepared.run().catch(() => undefined);
    return prepared.receipt;
  }

  liveSnapshot(sessionId: string): LiveDiscussionView | null {
    const live = this.live.get(sessionId);
    if (!live) return null;
    return { ...live, session: { ...live.session, runPlan: this.visiblePlan(sessionId, live.session.runPlan) } };
  }

  visiblePlan(sessionId: string, plan: ConvectionRunPlan | undefined): ConvectionRunPlan | undefined {
    const live = this.live.get(sessionId);
    if (plan && (plan.state === 'paused' || (live?.pauseAfterCurrent && live.runId === plan.runId))
      && this.rounds.snapshot(sessionId)?.runId === plan.runId) {
      return { ...plan, state: 'pause_pending' };
    }
    return plan;
  }

  roomActivity(sessionId: string, storedPlan?: ConvectionRunPlan): ConvectionRoomActivity {
    const activeRound = this.rounds.snapshot(sessionId);
    const live = this.live.get(sessionId);
    const plan = live && live.runId === activeRound?.runId ? live.session.runPlan : storedPlan;
    if (plan && activeRound?.round === 'public' && activeRound.runId === plan.runId) {
      return { activeRound, runPlan: structuredClone(this.visiblePlan(sessionId, plan) ?? null) };
    }
    return { activeRound, runPlan: activeRound?.round !== 'public' && plan?.state === 'paused'
      ? structuredClone(plan) : null };
  }

  async pauseRound(input: { sessionId: string; runId: string }) {
    const live = this.live.get(input.sessionId);
    const plan = live?.session.runPlan;
    if (!live || live.round !== 'public' || live.runId !== input.runId || !plan
      || plan.runId !== input.runId || plan.state === 'paused') throw planChanged();
    if (plan.currentStepIndex >= plan.steps.length || this.active.get(`${input.sessionId}:${input.runId}`)?.settling) throw planChanged();
    live.pauseAfterCurrent = true;
    this.publishPlan(live.session);
    return { ...input, pauseAfterCurrent: true as const };
  }

  async resumeRound(input: { sessionId: string; runId: string }) {
    const prepared = await this.prepareInput({ sessionId: input.sessionId, round: 'public' }, input.runId);
    if (this.closing) { await prepared.dispose(); this.assertOpen(); }
    void prepared.run().catch(() => undefined);
    return prepared.receipt;
  }

  async abortRound(input: { sessionId: string; runId: string }) {
    if (this.rounds.snapshot(input.sessionId)) {
      if (this.active.get(`${input.sessionId}:${input.runId}`)?.settling) throw planChanged();
      return this.commands.abort(input);
    }
    return this.sessions.withMutationLock(input.sessionId, async () => {
      const session = await this.sessions.require(input.sessionId);
      if (session.runPlan?.state !== 'paused' || session.runPlan.runId !== input.runId) throw planChanged();
      delete session.runPlan;
      await this.sessions.save(session);
      this.publishPlan(session);
      return { ...input, stopped: true as const };
    });
  }

  prepare(input: StartDiscussionRoundInput): Promise<PreparedConvectionRound> {
    return this.prepareInput(input);
  }

  private async prepareInput(input: StartDiscussionRoundInput, resumeId?: string): Promise<PreparedConvectionRound> {
    this.assertOpen();
    const pending = this.prepareRound(input, resumeId);
    this.preparing.add(pending);
    try { return await pending; } finally { this.preparing.delete(pending); }
  }

  private async prepareRound(input: StartDiscussionRoundInput, resumeId?: string): Promise<PreparedConvectionRound> {
    const existing = await this.sessions.require(input.sessionId);
    if (input.round === 'public' && existing.participantAgentIds.length === 0) {
      throw frameworkError({ code: 'CONVECTION_NO_PARTICIPANTS', kind: 'conflict',
        message: '会议没有与会 Agent；请先请入成员再发起公开轮次',
        source: 'convection.round-service', retryable: false });
    }
    const message = input.message?.trim() ?? '';
    if (input.round === 'chair' ? (!message || input.plan) : (!message && !input.plan && !resumeId)) {
      throw frameworkError({ code: 'CONVECTION_PLAN_INVALID', kind: 'validation', message: '请提供发言或席次计划',
        source: 'convection.round-service', retryable: false });
    }
    if (input.round === 'public' && input.plan && !resumeId) createRunPlan('', existing.participantAgentIds, input.plan);
    if (resumeId && (existing.runPlan?.state !== 'paused' || existing.runPlan.runId !== resumeId)) throw planChanged();
    this.assertOpen();
    const receipt = await this.commands.begin({ sessionId: input.sessionId, round: input.round });
    let session = existing;
    const key = `${receipt.sessionId}:${receipt.runId}`;
    const prepared: ConvectionPreparedRound = new ConvectionPreparedRound(receipt,
      onEvent => this.perform(session, message, receipt, onEvent,
        commit => this.settleRound(prepared, commit)),
      cause => this.finishPrepared(receipt, cause),
      () => this.commands.abort(receipt),
      () => {
        if (this.active.get(key) === prepared) this.active.delete(key);
        if (this.live.get(receipt.sessionId)?.runId === receipt.runId) {
          this.live.delete(receipt.sessionId);
          // Settlement failed; reload the durable room state after releasing the lease.
          this.feed?.publish({ type: 'session-changed', sessionId: receipt.sessionId });
        }
      }, () => this.assertOpen());
    this.active.set(key, prepared);
    try {
      session = await this.sessions.require(input.sessionId);
      if (resumeId) {
        const plan = session.runPlan;
        if (plan?.state !== 'paused' || plan.runId !== resumeId) throw planChanged();
        plan.runId = receipt.runId;
        plan.state = 'running';
      } else if (input.round === 'public') {
        session.runPlan = createRunPlan(receipt.runId, session.participantAgentIds, input.plan);
      }
      if (this.closing) { await prepared.dispose(); this.assertOpen(); }
      return prepared;
    } catch (error) { await prepared.dispose(error); throw error; }
  }

  private async finishPrepared(receipt: BeginConvectionRoundReceipt, cause?: unknown): Promise<void> {
    const status = cause === undefined ? 'aborted' : 'failed';
    const error = cause === undefined ? undefined : cause instanceof Error ? cause.message : String(cause);
    await this.commands.finish({ ...receipt, status, agentIds: [], ...(error ? { error } : {}) });
    this.feed?.publish({ type: 'round-end', ...receipt, status, ...(error ? { error } : {}) });
    this.feed?.publish({ type: 'session-changed', sessionId: receipt.sessionId });
  }

  async drain(): Promise<void> {
    await Promise.all([...this.active.values()].map(item => item.task?.catch(() => undefined)));
    if (this.terminalFailure !== undefined) throw this.terminalFailure;
  }

  private async settleRound(prepared: ConvectionPreparedRound,
    commit: () => Promise<unknown>): Promise<void> {
    try { await prepared.settle(commit); }
    catch (error) {
      // Background execution has no awaiting caller; retain the IO failure for drain/shutdown.
      this.terminalFailure = error;
      throw error;
    }
  }

  async shutdown(): Promise<void> {
    this.closing = true;
    const outcomes = await Promise.allSettled([
      ...this.preparing, ...[...this.active.values()].map(item => item.dispose()),
    ]);
    const failed = outcomes.find(result => result.status === 'rejected'
      && (result.reason as { data?: { code?: string } })?.data?.code !== 'CONVECTION_RUNTIME_CLOSING');
    if (failed?.status === 'rejected') throw failed.reason;
    if (this.terminalFailure !== undefined) throw this.terminalFailure;
  }

  private async perform(
    session: Awaited<ReturnType<ConvectionSessionService['require']>>,
    message: string,
    receipt: BeginConvectionRoundReceipt,
    onEvent: ConvectionEventSink,
    settle: (commit: () => Promise<unknown>) => Promise<void>,
  ): Promise<void> {
    const signal = this.rounds.signal(receipt.sessionId, receipt.runId);
    let status: ConvectionRoundEndStatus = 'completed';
    let error: string | undefined;
    let failure: unknown;
    const startedAgents = new Set<string>();
    const observe = this.eventSink(receipt, onEvent, startedAgents);
    try {
      this.live.set(receipt.sessionId, { session, round: receipt.round, runId: receipt.runId,
        speaker: receipt.round === 'chair' ? '会议助理' : '', draft: '', message });
      this.feed?.publish({ type: 'round-start', ...receipt, message });
      this.publishRoomActivity(session);
      if (signal.aborted) status = 'aborted';
      else if (receipt.round === 'public') await this.executor.speak(session, message, observe, signal, receipt.runId,
        () => this.publishPlan(session), () => !!this.live.get(receipt.sessionId)?.pauseAfterCurrent);
      else await this.executor.chair(session, message, observe, signal, receipt.runId);
      if (signal.aborted) status = 'aborted';
    } catch (cause) {
      failure = cause;
      status = signal.aborted ? 'aborted' : 'failed';
      error = cause instanceof Error ? cause.message : String(cause);
    }
    const plan = receipt.round === 'public' ? session.runPlan : undefined;
    const seatResults = plan && countPlanSeats(plan);
    await settle(async () => {
      try {
        if (plan) {
          if (status === 'completed' && this.live.get(receipt.sessionId)?.pauseAfterCurrent
            && !signal.aborted && plan.currentStepIndex < plan.steps.length) {
            plan.state = 'paused';
            status = 'paused';
          } else {
            delete session.runPlan;
            if (status === 'completed' && seatResults) {
              if (seatResults.completed === 0) {
                status = 'failed';
                error = '本次讨论没有席次成功完成公开发言';
              } else if (seatResults.completed < seatResults.total) status = 'partial';
            }
          }
          await this.sessions.save(session);
        }
      } catch (cause) {
        await this.commands.finish({ ...receipt, status: 'failed', error: String(cause), agentIds: [...startedAgents] });
        throw cause;
      }
      await this.commands.finish({ ...receipt, status, ...(error ? { error } : {}), agentIds: [...startedAgents],
        ...(seatResults ? { seatResults } : {}) });
    });
    if (plan) this.publishPlan(session);
    else this.publishRoomActivity(session);
    if (this.live.get(receipt.sessionId)?.runId === receipt.runId) this.live.delete(receipt.sessionId);
    this.feed?.publish({ type: 'round-end', sessionId: receipt.sessionId,
      runId: receipt.runId, round: receipt.round, status, ...(error ? { error } : {}),
      ...(seatResults ? { seatResults } : {}) });
    if (status === 'aborted') throw frameworkError({
      code: 'CONVECTION_ROUND_ABORTED', kind: 'cancelled', message: '对流轮次已停止',
      source: 'convection.round-service', retryable: false,
    });
    if (failure) throw failure;
    if (seatResults) onEvent({ type: 'round-result', status, seatResults });
  }

  private eventSink(receipt: BeginConvectionRoundReceipt, onEvent: ConvectionEventSink,
    startedAgents: Set<string>): ConvectionEventSink {
    return event => {
      if (event.type === 'agent-start') startedAgents.add(event.agentId);
      this.updateLive(receipt.sessionId, event);
      this.feed?.publish({ type: 'round-event', sessionId: receipt.sessionId,
        runId: receipt.runId, round: receipt.round, event });
      onEvent(event);
    };
  }

  private updateLive(sessionId: string, event: ConvectionStreamEvent): void {
    const current = this.live.get(sessionId);
    if (!current) return;
    if (event.type === 'agent-start') {
      current.speaker = event.label;
      current.speakingAgentId = event.agentId;
      current.startedStep = current.session.runPlan?.currentStepIndex;
      current.draft = '';
    } else if (event.type === 'token' || event.type === 'chair-token') {
      current.draft += event.chunk;
    } else if (event.type === 'agent-done' || event.type === 'agent-failed' || event.type === 'chair-done') {
      current.speakingAgentId = undefined;
      current.startedStep = undefined;
      current.draft = '';
    }
  }

  private publishPlan(session: ConvectionSessionData) {
    this.feed?.publish({ type: 'plan-changed', sessionId: session.id, runPlan: structuredClone(this.visiblePlan(session.id, session.runPlan) ?? null) });
    this.publishRoomActivity(session);
  }

  private publishRoomActivity(session: ConvectionSessionData) {
    this.feed?.publish({ type: 'room-activity-changed', sessionId: session.id,
      ...this.roomActivity(session.id, session.runPlan) });
  }

  private assertOpen(): void {
    if (!this.closing) return;
    throw frameworkError({
      code: 'CONVECTION_RUNTIME_CLOSING', kind: 'cancelled',
      message: '对流运行时正在关闭', source: 'convection.round-service', retryable: false,
    });
  }
}

function planChanged() {
  return frameworkError({ code: 'CONVECTION_PLAN_CHANGED', kind: 'conflict', message: '会议席次计划已变化，请刷新后重试',
    source: 'convection.round-service', retryable: false });
}
