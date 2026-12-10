import { withAgentActivity } from '../../../engine/shared/agent-activity.js';
import { requireSeasonSessionPort, type SeasonSessionPort } from '../sessions/season-session-port.js';
import { extractNextPrompt } from '../domain/self-loop.js';
import { nextTideRunAfterSuccess, nextTideRun } from '../domain/schedule.js';
import type { TideRunRecord } from '../domain/run.js';
import type { TideTask } from '../domain/task.js';
import type { TideRunRepository } from '../infrastructure/run-repository.js';
import type { TideTaskRepository } from '../infrastructure/task-repository.js';
import type { TideChangeFeed } from '../application/change-feed.js';
import { resolveTargetSessionId, type SaveResult } from '../sessions/session-resolver.js';
import { persistTideConversation } from './session-persistence.js';
import { recordTargetUsage } from '../sessions/session-resolver.js';
import type { TideRunStateRepository } from '../infrastructure/run-state-repository.js';
import type { TideUsageProgress } from '../domain/token-usage.js';
import { isTideRunAborted, type TideRunControl } from './run-control.js';
import type { ConversationEvent } from '../../../engine/conversation/session-runner-contracts.js';
import {
  executeTideConversation,
  TideConversationFailure,
  type TideConversationResult,
} from './tide-conversation.js';

export interface TideRunnerDependencies {
  dataDir: string;
  tasks: TideTaskRepository;
  runs: TideRunRepository;
  changes?: TideChangeFeed;
  runStates?: TideRunStateRepository;
  seasonSessions?: SeasonSessionPort;
  runControl?: TideRunControl;
  observeStream?(event: ConversationEvent): void;
}

export async function runTideTask(
  dependencies: TideRunnerDependencies,
  task: TideTask,
  isManual = false,
  runId?: string,
): Promise<TideRunRecord> {
  const run = () => withAgentActivity(
    task.agentId,
    'tide',
    () => runWithFailureBoundary(dependencies, task, isManual, runId),
  );
  if (dependencies.runControl?.signal.aborted) return run();
  if (task.pushMode !== 'designated') return run();
  const sessionId = resolveTargetSessionId(task);
  const release = requireSeasonSessionPort(dependencies.seasonSessions).acquire(task.agentId, sessionId);
  if (!release) return recordLeaseConflict(dependencies, task, sessionId, runId);
  try {
    return await run();
  } finally {
    release();
  }
}

async function runWithFailureBoundary(
  dependencies: TideRunnerDependencies,
  task: TideTask,
  isManual: boolean,
  runId?: string,
): Promise<TideRunRecord> {
  const startedAt = Date.now();
  const timestamp = new Date().toISOString();
  let delivered: TideRunRecord;
  try {
    dependencies.runControl?.signal.throwIfAborted();
    delivered = await executeTideTask(dependencies, task, isManual, startedAt, timestamp, runId);
  } catch (error) {
    const aborted = isTideRunAborted(error) || error instanceof TideConversationFailure && error.aborted;
    return recordFailure(dependencies, task, {
      timestamp, startedAt, sessionId: resolveTargetSessionId(task),
      error: error instanceof Error ? error.message : String(error),
      toolCalls: error instanceof TideConversationFailure ? error.toolCalls : [],
      turns: error instanceof TideConversationFailure ? error.turns : 0,
      usage: error instanceof TideConversationFailure ? error.usage : undefined,
      notices: error instanceof TideConversationFailure ? error.notices : undefined,
    }, !aborted, runId, aborted ? 'aborted' : 'error');
  }
  return persistRunOutcome(dependencies, delivered);
}

async function executeTideTask(
  dependencies: TideRunnerDependencies,
  task: TideTask,
  isManual: boolean,
  startedAt: number,
  timestamp: string,
  runId?: string,
): Promise<TideRunRecord> {
  const conversation = await executeTideConversation(dependencies.dataDir, task,
    async (usage, resolved) => {
      if (runId && dependencies.runStates) {
        await dependencies.runStates.recordUsage(task.id, runId, usage);
      }
      if (await recordTargetUsage(dependencies.dataDir, task, resolved, usage)) {
        dependencies.changes?.publish({ scope: 'session', agentId: task.agentId,
          taskId: task.id, sessionId: resolved.sessionId });
      }
    }, async message => {
      if (runId && dependencies.runStates) {
        await dependencies.runStates.recordCompactionNotice(task.id, runId, message);
      }
    }, async (event, sessionId, revision) => {
      if (runId && dependencies.runStates) {
        await dependencies.runStates.recordCompactionProgress(task.id, runId, event, sessionId, revision);
      }
    }, dependencies.seasonSessions, dependencies.runControl?.signal, async request => {
      if (runId && dependencies.runStates) await dependencies.runStates.recordModelRequest?.(task.id, runId, request);
    }, dependencies.observeStream);
  const loop = task.selfLoop ? extractNextPrompt(conversation.answer) : null;
  const answer = loop?.cleaned ?? conversation.answer;
  dependencies.runControl?.beginCommit();
  const saved = await persistTideConversation(
    dependencies.dataDir, task, conversation, answer, dependencies.changes);
  return successRecord(task, conversation, saved, answer, timestamp, startedAt, isManual, loop?.next ?? undefined, runId);
}

function successRecord(
  task: TideTask,
  conversation: TideConversationResult,
  saved: SaveResult,
  answer: string,
  timestamp: string,
  startedAt: number,
  isManual: boolean,
  nextPrompt?: string,
  runId?: string,
): TideRunRecord {
  return {
    taskId: task.id, ...(runId ? { runId } : {}), timestamp, status: 'success',
    sessionId: conversation.resolved.sessionId,
    agentId: task.agentId,
    pushMode: task.pushMode,
    sessionState: saved.sessionState,
    answer, rawContent: conversation.rawContent, toolCalls: conversation.toolCalls,
    turns: conversation.turns, durationMs: Date.now() - startedAt,
    ...(conversation.usage ? { usage: conversation.usage } : {}),
    ...(conversation.notices ? { notices: conversation.notices } : {}),
    settlement: { at: new Date().toISOString(), countRepeat: !isManual || task.enabled,
      roundSeq: saved.roundSeq, archiveBatch: saved.archiveBatch, nextPrompt },
  };
}

interface FailureDetails {
  timestamp: string;
  startedAt: number;
  sessionId: string;
  error: string;
  toolCalls: TideRunRecord['toolCalls'];
  turns: number;
  usage?: TideUsageProgress;
  notices?: string[];
}

async function recordFailure(
  dependencies: TideRunnerDependencies,
  task: TideTask,
  details: FailureDetails,
  countFailure = true,
  runId?: string,
  status: 'error' | 'aborted' = 'error',
): Promise<TideRunRecord> {
  dependencies.runControl?.seal();
  const record: TideRunRecord = {
    taskId: task.id, ...(runId ? { runId } : {}), timestamp: details.timestamp,
    status, sessionId: details.sessionId,
    agentId: task.agentId,
    pushMode: task.pushMode,
    answer: '', rawContent: '', toolCalls: details.toolCalls, turns: details.turns,
    durationMs: Date.now() - details.startedAt, error: details.error,
    ...(details.usage ? { usage: details.usage } : {}),
    ...(details.notices?.length ? { notices: details.notices } : {}),
    settlement: { at: new Date().toISOString(), countFailure },
  };
  return persistRunOutcome(dependencies, record);
}

export function recordAbortedTideRun(dependencies: TideRunnerDependencies,
  task: TideTask, runId: string): Promise<TideRunRecord> {
  return recordFailure(dependencies, task, { timestamp: new Date().toISOString(),
    startedAt: Date.now(), sessionId: resolveTargetSessionId(task),
    error: '本轮潮汐执行已中止', toolCalls: [], turns: 0 }, false, runId, 'aborted');
}

async function persistRunOutcome(
  dependencies: TideRunnerDependencies, record: TideRunRecord,
): Promise<TideRunRecord> {
  // These writes can fail independently. Secondary persistence must never change the actual outcome.
  try { await dependencies.runs.save(record); }
  catch {
    const { taskId, runId } = record;
    console.warn('[tide] 运行记录保存失败', { taskId, runId });
    if (runId && dependencies.runStates) {
      try { await dependencies.runStates.savePendingOutcome(taskId, runId, record); }
      catch { console.warn('[tide] 运行结果恢复副本保存失败', { taskId, runId }); }
    }
  }
  try { await settleTideRun(dependencies.tasks, record); }
  catch { console.warn('[tide] 运行已结束，任务结算待补写', { taskId: record.taskId, runId: record.runId }); }
  return record;
}

/** Apply a stored terminal outcome once. Admission reconciles the last run before replacing it. */
export async function settleTideRun(tasks: TideTaskRepository, record: TideRunRecord): Promise<void> {
  const settlement = record.settlement;
  if (!settlement) return;
  await tasks.mutate(record.taskId, fresh => {
    if (record.runId && fresh.lastSettledRunId === record.runId) return fresh;
    fresh.lastSettledRunId = record.runId;
    fresh.lastRun = record.timestamp;
    const at = Date.parse(settlement.at);
    if (record.status === 'success') {
      const countRepeat = settlement.countRepeat ?? !(settlement.manual && !fresh.enabled);
      if (countRepeat) {
        if (fresh.repeatCount > 0) fresh.repeatCount -= 1;
        fresh.nextRun = preserveLaterSchedule(fresh.nextRun, nextTideRunAfterSuccess(fresh.repeatCount, fresh.schedule, at));
      }
      fresh.consecutiveErrors = 0;
      fresh.targetSessionId = record.sessionId;
      if (settlement.roundSeq !== undefined) fresh.roundSeq = settlement.roundSeq;
      if (settlement.archiveBatch !== undefined) fresh.archiveBatch = settlement.archiveBatch;
      if (settlement.nextPrompt) {
        fresh.originalPrompt ??= fresh.prompt;
        fresh.prompt = settlement.nextPrompt;
      }
    } else {
      fresh.nextRun = fresh.enabled ? preserveLaterSchedule(fresh.nextRun, nextTideRun(fresh.schedule, at)) : undefined;
      if (settlement.countFailure && ++fresh.consecutiveErrors >= 3) fresh.enabled = false;
    }
    return fresh;
  });
}

function preserveLaterSchedule(current?: string, proposed?: string): string | undefined {
  return current && proposed && Date.parse(current) > Date.parse(proposed) ? current : proposed;
}

function recordLeaseConflict(
  dependencies: TideRunnerDependencies,
  task: TideTask,
  sessionId: string,
  runId?: string,
): Promise<TideRunRecord> {
  const timestamp = new Date().toISOString();
  return recordFailure(dependencies, task, {
    timestamp, startedAt: Date.now(), sessionId,
    error: `指定的季风会话正在执行中：${sessionId}`, toolCalls: [], turns: 0,
  }, false, runId);
}
