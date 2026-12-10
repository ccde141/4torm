import type { ContextMessage } from '../../shared/types.js';
import { TeamStore } from './store.js';
import type { TeamMember, TeamPermissions } from './types.js';
import { teamActivity, type TeamActivityEvent } from './activity.js';
import { TeamMailbox, internalMessage, hasInternalMessage } from './mailbox.js';
import type { ConversationEvent } from '../session-runner-contracts.js';

export interface MemberControl {
  report(content: string, id: string): Promise<unknown>;
  inbox(context: ContextMessage[]): Promise<{ messages: string[]; commit(): Promise<void> }>;
  observe(event: ConversationEvent): void;
}

export type MemberExecutor = (member: TeamMember, task: string,
  checkpoint: (context: ContextMessage[]) => Promise<void>, signal: AbortSignal, control: MemberControl) => Promise<string>;

interface PendingReport {
  memberId: string;
  runId: string;
  outcome: 'completed' | 'failed' | 'aborted';
  content: string;
  error?: string;
  writing?: Promise<void>;
}

export class TeamReportWriteError extends Error {}

/** Owns live executions only. TeamStore remains the durable source of truth. */
export class TeamRuntime {
  private readonly active = new Map<string, { controller: AbortController; done: Promise<void> }>();
  private readonly pendingReports = new Map<string, PendingReport>();
  private stopVersion = 0;
  private readonly listeners = new Set<(event: TeamActivityEvent) => void>();
  readonly mailbox: TeamMailbox;
  constructor(readonly store: TeamStore, private execute: MemberExecutor) { this.mailbox = store.mailbox(); }
  configure(execute: MemberExecutor): void { this.execute = execute; }

  async dispatch(memberId: string, task: string, policy: TeamPermissions, requestId?: string) {
    const version = this.stopVersion;
    for (const pending of this.pendingReports.values()) {
      if (pending.memberId === memberId) await this.writeReport(pending);
    }
    const run = await this.store.start(memberId, task, policy, requestId);
    if (run.replayed) return run;
    this.publish(teamActivity('dispatched', { memberId, runId: run.id, preview: task }));
    this.launch(memberId, run.id, task, version);
    return run;
  }

  async startNew(definition: unknown, task: string, policy: TeamPermissions, requestId: string) {
    const version = this.stopVersion;
    const run = await this.store.createAndStart(definition, task, policy, requestId);
    if (run.replayed) {
      const pending = this.pendingReports.get(run.id);
      if (!pending) return run;
      await this.writeReport(pending);
      return { ...run, status: pending.outcome };
    }
    this.publish(teamActivity('dispatched', { memberId: run.memberId, runId: run.id, preview: task,
      memberName: typeof definition === 'object' && definition && 'name' in definition ? String(definition.name) : undefined }));
    this.launch(run.memberId, run.id, task, version);
    return run;
  }

  private launch(memberId: string, runId: string, task: string, version: number): void {
    const controller = new AbortController();
    if (version !== this.stopVersion) controller.abort();
    const done = this.perform(memberId, runId, task, controller.signal, this.execute);
    this.active.set(runId, { controller, done });
    void done.catch(error => {
      console.error('[conversation.team] Failed to persist execution outcome', error);
    }).finally(() => this.active.delete(runId));
  }

  private async perform(memberId: string, runId: string, task: string, signal: AbortSignal, execute: MemberExecutor): Promise<void> {
    let content: string;
    let outcome: 'completed' | 'failed' | 'aborted' = 'completed';
    let observations = Promise.resolve();
    let missed = 0, lastObservationError = '';
    const observe = (event: ConversationEvent) => {
      if (!['tool-call', 'tool-result', 'model-request', 'compact-start', 'compact-done', 'compact-failed'].includes(event.type)) return;
      if (event.type === 'model-request' && event.request.state !== 'prepared') return;
      const phase = event.type === 'tool-call' ? 'tool-exec' : event.type === 'tool-result' ? 'tool-completed'
        : event.type === 'compact-start' || (event.type === 'model-request' && event.request.purpose === 'compaction')
          ? 'compacting' : event.type === 'compact-failed' ? 'compaction-failed' : 'model';
      observations = observations.then(() => this.store.activity(memberId, runId,
        phase,
        'tool' in event ? event.tool : undefined, event.type === 'tool-result' ? event.result : undefined))
        .catch(error => {
          missed++;
          lastObservationError = error instanceof Error ? error.message : String(error);
        });
    };
    try {
      const member = (await this.store.read()).members.find(item => item.id === memberId)!;
      content = await execute(member, task, context => this.store.checkpoint(memberId, runId, context), signal, {
        observe,
        report: (content, id) => this.mailbox.send(memberId, runId, 'to-main', content, id),
        inbox: async context => {
          const state = await this.store.read();
          const pending = (state.messages ?? []).filter(message => !message.branchHistory && message.status === 'queued'
            && message.direction === 'to-member' && message.memberId === memberId && message.runId === runId);
          return { messages: pending.filter(message => !hasInternalMessage(context, message.id)).map(internalMessage),
            commit: () => this.mailbox.included(pending.map(message => message.id)) };
        },
      });
      if (signal.aborted) outcome = 'aborted';
    } catch (error) {
      outcome = signal.aborted ? 'aborted' : 'failed';
      content = error instanceof Error ? error.message : String(error);
    }
    await observations;
    if (outcome === 'aborted') {
      let reason: string;
      try { reason = (await this.store.read()).members.find(item => item.id === memberId)?.run?.stopReason ?? ''; }
      catch (error) { reason = `[停止原因读取失败] ${error instanceof Error ? error.message : String(error)}`; }
      content = `Execution stopped. ${reason}\n${content}`;
    }
    if (missed) content += `\n[Agent 团队进度记录] ${missed} 条进度未确认写入。最近一次错误：${lastObservationError}`;
    const pending = { memberId, runId, outcome, content };
    this.pendingReports.set(runId, pending);
    // The next wait or dispatch can retry this receipt without restarting the executor.
    await this.writeReport(pending).catch(error => console.error('[conversation.team]', error.message));
  }

  private writeReport(pending: PendingReport): Promise<void> {
    if (this.pendingReports.get(pending.runId) !== pending) return Promise.resolve();
    return pending.writing ??= this.store.finish(pending.memberId, pending.runId, pending.outcome, pending.content)
      .then(report => {
        this.pendingReports.delete(pending.runId);
        this.publish(teamActivity('reported', { memberId: pending.memberId, runId: pending.runId,
          reportId: report.id, outcome: report.outcome, preview: report.content }, report.createdAt));
      }).catch(error => {
        pending.error = error instanceof Error ? error.message : String(error);
        throw new TeamReportWriteError(`成员 ${pending.memberId} 的运行 ${pending.runId} 已结束，回执尚未确认写入：${pending.error}`);
      }).finally(() => { pending.writing = undefined; });
  }

  reportWriteErrors() {
    return [...this.pendingReports.values()].filter(report => report.error !== undefined)
      .map(({ memberId, runId, error }) => ({ memberId, runId, error }));
  }

  subscribe(listener: (event: TeamActivityEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async acknowledge(ids: string[]): Promise<void> {
    const reports = await this.store.acknowledge(ids);
    for (const report of reports) this.publish(teamActivity('acknowledged', {
      memberId: report.memberId, runId: report.runId, reportId: report.id,
    }));
  }

  async review(id: string, decision: string, reason: string): Promise<void> {
    const report = await this.store.review(id, decision, reason);
    if (report) this.publish(teamActivity('reviewed', { memberId: report.memberId,
      runId: report.runId, reportId: report.id, decision, preview: reason }));
  }

  private publish(event: TeamActivityEvent): void {
    for (const listener of this.listeners) {
      try { listener(event); }
      catch (error) { console.error('[conversation.team] Activity delivery failed', error); }
    }
  }

  stop(): void {
    this.stopVersion++;
    for (const run of this.active.values()) run.controller.abort();
  }
  isActive(): boolean { return this.active.size > 0; }
  async stopMember(memberId: string, runId: string, reason: string) {
    await this.store.requestStop(memberId, runId, reason);
    const active = this.active.get(runId);
    active?.controller.abort();
    const state = await this.store.read();
    const member = state.members.find(item => item.id === memberId)!;
    const status = member.run?.id === runId ? member.run.status : state.reports.find(report => report.runId === runId)?.outcome;
    return { memberId, runId, status: status === 'running' ? 'stopping' : status };
  }
  async waitForProgress(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancel: (() => void) | undefined;
    const boundary = new Promise<void>(resolve => {
      timer = setTimeout(resolve, 1000);
      cancel = resolve;
      signal?.addEventListener('abort', cancel, { once: true });
    });
    try { await Promise.race([...this.active.values()].map(run => run.done).concat(boundary)); }
    finally {
      clearTimeout(timer);
      if (cancel) signal?.removeEventListener('abort', cancel);
    }
  }
  async waitBriefly(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw new Error('TEAM_WAIT_ABORTED');
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let cancel: (() => void) | undefined;
    const boundary = new Promise<void>((resolve, reject) => {
      timeout = setTimeout(resolve, 30_000);
      cancel = () => reject(new Error('TEAM_WAIT_ABORTED'));
      signal?.addEventListener('abort', cancel, { once: true });
    });
    try { await Promise.race([this.wait(), boundary]); }
    finally {
      if (timeout) clearTimeout(timeout);
      if (cancel) signal?.removeEventListener('abort', cancel);
    }
  }
  async wait(): Promise<void> {
    await Promise.all([...this.active.values()].map(run => run.done));
    const writes = await Promise.allSettled([...this.pendingReports.values()].map(report => this.writeReport(report)));
    for (const write of writes) if (write.status === 'rejected') throw write.reason;
  }
}
