import { frameworkError, frameworkErrorFromUnknown } from '../../../engine/shared/framework-error.js';
import { nextTideRun, parseTideSchedule } from '../domain/schedule.js';
import type { TideTaskRepository } from '../infrastructure/task-repository.js';
import type { TideRunRepository } from '../infrastructure/run-repository.js';
import type { TideRunStateRepository } from '../infrastructure/run-state-repository.js';
import { PendingWorkTracker } from './pending-work.js';
import type { TideRunRecord } from '../domain/run.js';
import type { TideTask } from '../domain/task.js';
import { recordAbortedTideRun, runTideTask, settleTideRun, type TideRunnerDependencies } from './runner.js';
import { TideTaskRunGate } from './task-run-gate.js';
import { isTideRunAborted, TideRunControl, type TideRunAbortReceipt } from './run-control.js';
import { projectTideStreamActivity, type TideStreamActivity } from './stream-activity.js';

const TICK_MS = 1_000;
const DAILY_DUE_WINDOW_MS = 60_000;

export interface TideSchedulerDependencies {
  dataDir: string;
  tasks: TideTaskRepository;
  runs: TideRunRepository;
  runStates: TideRunStateRepository;
  changes?: TideRunnerDependencies['changes'];
  seasonSessions?: TideRunnerDependencies['seasonSessions'];
  execute?: TideTaskExecutor;
}

export type TideTaskExecutor = (
  dependencies: TideRunnerDependencies,
  task: TideTask,
  manual: boolean,
  runId: string,
) => Promise<TideRunRecord>;

export class TideScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopping = false;
  private readonly shutdownController = new AbortController();
  private activeSince = Date.now();
  private timeZone = localTimeZone();
  private scanning: Promise<void> | null = null;
  private readonly missedDailyRuns = new Map<string, { schedule: string; nextRun: string }>();
  private readonly pending = new PendingWorkTracker();
  private readonly gate = new TideTaskRunGate();
  private readonly activeRuns = new Map<string, TideRunControl>();
  private readonly streamActivities = new Map<string, { runId: string; activity: TideStreamActivity }>();
  private scheduledTrigger: ((taskId: string) => Promise<unknown>) | null = null;

  constructor(private readonly dependencies: TideSchedulerDependencies) {}

  bindScheduledTrigger(trigger: (taskId: string) => Promise<unknown>): void {
    if (this.scheduledTrigger) throw schedulerError('TIDE_TRIGGER_ALREADY_BOUND', '定时触发入口已绑定');
    this.scheduledTrigger = trigger;
  }

  start(): void {
    this.assertOpen();
    if (this.timer) return;
    if (!this.scheduledTrigger) throw schedulerError('TIDE_TRIGGER_UNBOUND', '定时触发入口尚未绑定');
    this.stopping = false;
    this.activeSince = Date.now();
    this.timeZone = localTimeZone();
    this.scanInBackground();
    this.timer = setInterval(() => {
      this.scanInBackground();
    }, TICK_MS);
  }

  stop(): void {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  beginShutdown(): void {
    this.stop();
    this.shutdownController.abort(schedulerError('TIDE_SCHEDULER_CLOSING', '潮汐运行时正在关闭'));
    for (const control of this.activeRuns.values()) control.abort();
  }

  get shutdownSignal(): AbortSignal { return this.shutdownController.signal; }

  async drain(): Promise<void> {
    await this.pending.drain();
  }

  async recoverRuns(): Promise<number> {
    for (const task of (await this.dependencies.tasks.read()).tasks) {
      try { await this.reconcileLastRun(task); }
      catch (error) {
        const { code } = frameworkErrorFromUnknown(error, 'tide.scheduler');
        console.warn('[tide] 恢复运行结算失败', { taskId: task.id, code });
      }
    }
    return this.dependencies.runStates.recoverCrashed();
  }

  isRunning(taskId: string): boolean {
    return this.gate.has(taskId);
  }

  readStreamActivity(taskId: string, runId: string): TideStreamActivity | undefined {
    const live = this.streamActivities.get(taskId);
    return live?.runId === runId ? live.activity : undefined;
  }

  runNow(taskId: string, acknowledgeNotice = false): Promise<string | null> {
    return this.trackAdmission(this.startTask(taskId, true, acknowledgeNotice));
  }

  async runScheduled(taskId: string): Promise<string> {
    const runId = await this.trackAdmission(this.startTask(taskId, false));
    if (!runId) throw schedulerError('TIDE_TASK_BUSY', '潮汐任务正在执行');
    return runId;
  }

  async exclusive<T>(taskId: string, work: () => Promise<T>): Promise<T | undefined> {
    this.assertOpen();
    const started = this.gate.start(taskId, work);
    return started.accepted ? this.trackAdmission(started.result) : undefined;
  }

  /** A configuration command holding the task reservation must apply an earlier outcome first. */
  async reconcileTask(taskId: string): Promise<TideTask | undefined> {
    const task = await this.dependencies.tasks.get(taskId);
    return task ? this.reconcileLastRun(task) : undefined;
  }

  async abortRun(taskId: string, runId: string): Promise<TideRunAbortReceipt> {
    const state = await this.dependencies.runStates.getRun(taskId, runId);
    if (!state) throw frameworkError({ code: 'TIDE_RUN_NOT_FOUND', kind: 'not_found',
      message: '潮汐执行不存在', source: 'tide.scheduler', retryable: false });
    if (state.status !== 'queued' && state.status !== 'running') {
      return { taskId, runId, accepted: false, status: state.status };
    }
    const control = this.activeRuns.get(taskId);
    if (!control || control.runId !== runId) {
      throw schedulerError('TIDE_RUN_NOT_ACTIVE', '该执行不是当前可中止的潮汐执行');
    }
    return control.abort();
  }

  async scanDue(): Promise<void> {
    if (this.stopping) return;
    if (this.scanning) return this.scanning;
    const scan = this.scanTasks();
    this.scanning = scan;
    try {
      await scan;
    } finally {
      if (this.scanning === scan) this.scanning = null;
    }
  }

  private scanInBackground(): void {
    if (this.stopping || this.scanning) return;
    this.pending.track(this.scanDue()).catch(error => console.error('[tide] tick failed', error));
  }

  private async scanTasks(): Promise<void> {
    const trigger = this.scheduledTrigger;
    if (!trigger) throw schedulerError('TIDE_TRIGGER_UNBOUND', '定时触发入口尚未绑定');
    const zone = localTimeZone();
    const zoneChanged = zone !== this.timeZone;
    const { tasks } = await this.dependencies.tasks.read();
    const taskIds = new Set(tasks.map(task => task.id));
    for (const taskId of this.missedDailyRuns.keys()) {
      if (!taskIds.has(taskId)) this.missedDailyRuns.delete(taskId);
    }
    for (const task of tasks) {
      if (this.stopping) return;
      try {
        if (!task.enabled || task.repeatCount === 0) {
          this.missedDailyRuns.delete(task.id);
          continue;
        }
        const now = Date.now();
        if (this.gate.has(task.id)) {
          if (parseTideSchedule(task.schedule).kind === 'daily' && task.nextRun
            && Date.parse(task.nextRun) <= now) {
            this.missedDailyRuns.set(task.id, { schedule: task.schedule, nextRun: task.nextRun });
          }
          continue;
        }
        const missed = this.missedDailyRuns.get(task.id);
        if ((missed?.schedule === task.schedule && missed.nextRun === task.nextRun)
          || needsDailyReschedule(task, now, this.activeSince, zoneChanged) || !task.nextRun) {
          await this.reschedule(task, now);
        } else if (Date.parse(task.nextRun) <= now) {
          await trigger(task.id);
        }
        this.missedDailyRuns.delete(task.id);
      } catch (error) {
        // A changed task snapshot must not block the rest of this scan.
        const { code } = frameworkErrorFromUnknown(error, 'tide.scheduler');
        if (code !== 'TIDE_TASK_NOT_DUE' && code !== 'TIDE_TASK_NOT_FOUND'
          && code !== 'TIDE_TASK_BUSY' && code !== 'TIDE_TASK_PLAN_CHANGED' && code !== 'TIDE_SCHEDULER_CLOSING') {
          console.warn('[tide] 单任务调度失败', { taskId: task.id, code });
        }
      }
    }
    this.timeZone = zone;
  }

  private reschedule(task: TideTask, now: number): Promise<boolean> {
    return this.dependencies.tasks.reschedule(task.id,
      { schedule: task.schedule, nextRun: task.nextRun }, nextTideRun(task.schedule, now));
  }

  private async reconcileLastRun(task: TideTask): Promise<TideTask> {
    const { tasks, runs, runStates } = this.dependencies;
    const state = await runStates.get(task.id);
    if (!state) return task;
    const needsFinish = state.status === 'running' || state.status === 'queued' || state.status === 'crashed';
    if (!state.pendingOutcome && !needsFinish && state.runId === task.lastSettledRunId) return task;
    const record = state.pendingOutcome ?? await runs.get(task.id, state.runId);
    if (!record) return task;
    if (needsFinish) await this.finishRun(task.id, state.runId, record);
    await settleTideRun(tasks, record);
    if (state.pendingOutcome) {
      if (!await runs.get(task.id, state.runId)) await runs.save(record);
      await runStates.clearPendingOutcome(task.id, state.runId);
    }
    return (await tasks.get(task.id)) ?? task;
  }

  private async startTask(taskId: string, manual: boolean, acknowledgeNotice = false): Promise<string | null> {
    this.assertOpen();
    const reservation = this.gate.acquire(taskId);
    if (!reservation) return null;
    let runId: string;
    try {
      const task = await this.reconcileTask(taskId);
      if (!task) throw taskNotFound(taskId);
      this.assertOpen();
      if (!manual && (this.stopping || !isDue(task, Date.now(), this.activeSince))) {
        throw schedulerError('TIDE_TASK_NOT_DUE', '潮汐任务尚未到定时执行时间');
      }
      if (task.pendingSessionDeletion) {
        throw schedulerError('TIDE_SESSION_DELETION_PENDING', '潮汐会话正在清理，请稍后重试');
      }
      runId = (await this.dependencies.runStates.create(
        taskId, manual ? 'manual' : 'schedule', task.agentId, acknowledgeNotice,
      )).runId;
      // Reserve this occurrence before executing anything with side effects.
      if (!manual) {
        let consumed: boolean;
        try {
          consumed = await this.reschedule(task, Math.max(Date.now(), Date.parse(task.nextRun!)));
        } catch (error) {
          await this.dependencies.runStates.finish(taskId, runId, 'failed', {
            code: 'TIDE_SCHEDULE_ADVANCE_FAILED',
            message: error instanceof Error ? error.message : String(error),
          });
          throw error;
        }
        if (!consumed) {
          await this.dependencies.runStates.finish(taskId, runId, 'aborted');
          throw schedulerError('TIDE_TASK_PLAN_CHANGED', '潮汐计划已变更，本次触发已取消');
        }
      }
    } catch (error) {
      reservation.release();
      throw error;
    }
    const control = new TideRunControl(taskId, runId);
    this.activeRuns.set(taskId, control);
    // A shutdown during the queued-state write still owns this run's aborted terminal record.
    if (this.shutdownSignal.aborted) control.abort();
    const execution = this.executeReserved(taskId, runId, manual, control)
      .finally(() => {
        if (this.activeRuns.get(taskId) === control) this.activeRuns.delete(taskId);
        reservation.release();
      });
    this.pending.track(execution).catch(error => console.error(`[tide] run failed: ${taskId}`, error));
    return runId;
  }

  private trackAdmission<T>(admission: Promise<T>): Promise<T> {
    // Admission failures stay visible to their caller without interrupting the drain of other work.
    void this.pending.track(admission.then(() => undefined, () => undefined));
    return admission;
  }

  private assertOpen(): void {
    this.shutdownSignal.throwIfAborted();
  }

  private async executeReserved(taskId: string, runId: string, manual: boolean,
    control: TideRunControl): Promise<void> {
    let executingTask: TideTask | null = null;
    let outcome: TideRunRecord | undefined;
    let skip = false;
    try {
      const task = await this.dependencies.tasks.get(taskId);
      if (!task) throw taskNotFound(taskId);
      executingTask = task;
      await this.dependencies.runStates.markRunning(taskId, runId, task.agentId);
      control.signal.throwIfAborted();
      if (!manual && (this.stopping || !task.enabled || task.repeatCount === 0)) {
        skip = true;
        return;
      }
      const execute = this.dependencies.execute ?? runTideTask;
      let lastNoticeAt = 0;
      outcome = await execute({ ...this.dependencies, runControl: control, observeStream: event => {
        if (this.activeRuns.get(taskId) !== control || control.signal.aborted) return;
        const previous = this.readStreamActivity(taskId, runId);
        const now = Date.now();
        const activity = projectTideStreamActivity(previous, event, now);
        if (activity === previous) return;
        if (activity) this.streamActivities.set(taskId, { runId, activity });
        else this.streamActivities.delete(taskId);
        const sameStage = activity?.phase === previous?.phase && activity?.tool === previous?.tool;
        if (sameStage && now - lastNoticeAt < 1_000) return;
        lastNoticeAt = now;
        this.dependencies.changes?.publish({ scope: 'stream', taskId, runId, agentId: task.agentId,
          sessionId: task.targetSessionId });
      } }, task, manual, runId);
    } catch (error) {
      let failure = error;
      if (isTideRunAborted(error) && executingTask) {
        try {
          outcome = await recordAbortedTideRun({ ...this.dependencies, runControl: control }, executingTask, runId);
          return;
        } catch (persistError) { failure = persistError; }
      }
      await this.dependencies.runStates.finish(taskId, runId, 'failed', {
        code: 'TIDE_RUN_EXECUTION_FAILED',
        message: failure instanceof Error ? failure.message : String(failure),
      });
      throw failure;
    } finally {
      if (this.readStreamActivity(taskId, runId)) this.streamActivities.delete(taskId);
      if (outcome) await this.finishRun(taskId, runId, outcome);
      else if (skip) await this.dependencies.runStates.finish(taskId, runId, 'aborted');
    }
  }

  private async finishRun(taskId: string, runId: string, record: TideRunRecord): Promise<void> {
    if (record.status === 'success') {
      await this.dependencies.runStates.finish(taskId, runId, 'completed');
    } else if (record.status === 'aborted') {
      await this.dependencies.runStates.finish(taskId, runId, 'aborted');
    } else {
      await this.dependencies.runStates.finish(taskId, runId, 'failed', {
        code: 'TIDE_RUN_FAILED', message: record.error ?? '潮汐运行失败',
      });
    }
  }
}

function isDue(task: TideTask, now: number, activeSince: number): boolean {
  if (!task.enabled || task.repeatCount === 0 || !task.nextRun) return false;
  const due = Date.parse(task.nextRun);
  if (!Number.isFinite(due) || due > now) return false;
  return parseTideSchedule(task.schedule).kind === 'interval'
    || (due > activeSince && now - due < DAILY_DUE_WINDOW_MS);
}

function needsDailyReschedule(task: TideTask, now: number, activeSince: number, zoneChanged: boolean): boolean {
  const schedule = parseTideSchedule(task.schedule);
  if (schedule.kind !== 'daily') return false;
  if (!task.nextRun || zoneChanged) return true;
  const due = new Date(task.nextRun);
  return !Number.isFinite(due.getTime()) || due.getTime() <= activeSince
    || now - due.getTime() >= DAILY_DUE_WINDOW_MS
    || due.getHours() !== schedule.hour || due.getMinutes() !== schedule.minute;
}

function localTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

function taskNotFound(taskId: string) {
  return frameworkError({
    code: 'TIDE_TASK_NOT_FOUND', kind: 'not_found',
    message: '潮汐任务不存在', source: 'tide.scheduler', retryable: false,
    details: { taskId },
  });
}

function schedulerError(code: string, message: string) {
  return frameworkError({ code, kind: 'conflict', message,
    source: 'tide.scheduler', retryable: false });
}
