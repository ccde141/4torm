import fs from 'node:fs/promises';
import path from 'node:path';
import type { NodeExecutor, WorkflowGraph, WorkflowMode } from '../engine/tradewind/foundation/types/index.js';
import { validateWorkflow } from '../engine/tradewind/foundation/workflow-validator.js';
import { Orchestrator, LoopController } from '../engine/tradewind/orchestrator/index.js';
import { ArchiveManager } from '../engine/tradewind/orchestrator/archive-manager.js';
import { handoffRecoveryPath, loadHandoffRecovery, type HandoffCheckpoint } from
  '../engine/tradewind/orchestrator/handoff-checkpoint.js';
import { prepareHandoffRecoveryTrace } from '../engine/tradewind/orchestrator/recovery-trace.js';
import { EntryExecutor } from '../engine/tradewind/nodes/entry.js';
import { OutputExecutor } from '../engine/tradewind/nodes/output.js';
import { AgentExecutor } from '../engine/tradewind/nodes/agent.js';
import { MeetingExecutor } from '../engine/tradewind/nodes/meeting.js';
import { NoteExecutor } from '../engine/tradewind/nodes/note.js';
import { HumanGateExecutor } from '../engine/tradewind/nodes/human-gate.js';
import { autoProfileToLoopConfig, findProfile, loadProfiles } from '../engine/tradewind/foundation/profile-store.js';
import { pushExecutionLifecycle } from '../engine/tradewind/streaming/unified-stream.js';
import { FrameworkError, frameworkError } from '../engine/shared/framework-error.js';
import {
  getTradewindExecutions, reserveTradewindExecution, finishTradewindStart,
  selectTradewindExecution, slotIsRunning,
  type TradewindExecutionIdentity, type TradewindExecutionSlot,
} from './tradewind-execution-registry.js';
export { getTradewindExecutions } from './tradewind-execution-registry.js';
export type { TradewindExecutionIdentity } from './tradewind-execution-registry.js';

export interface TradewindTrigger {
  source: 'user' | 'conversation';
  sessionId?: string;
  agentId?: string;
}

export interface StartTradewindInput {
  dataDir: string;
  graph: WorkflowGraph;
  workflowId: string;
  initialInput?: string;
  mode?: WorkflowMode;
  profileId?: string;
  trigger: TradewindTrigger;
  workflowName?: string;
}

type StartSavedTradewindInput = Omit<StartTradewindInput, 'graph' | 'workflowName'> & {
  readDefinition(): Promise<Pick<StartTradewindInput, 'graph' | 'workflowName'>>;
};

export interface TradewindStartResult {
  workflowId: string;
  workflowName: string;
  executionId: string;
  runDir: string;
  status: 'running';
  loop?: true;
}

interface TradewindRecoveryIdentity { dataDir: string; workflowId: string; executionId: string }

export interface TradewindRunRecovery {
  state: HandoffCheckpoint['phase'] | 'unavailable';
  canResume: boolean;
  revision?: number;
  nodeId?: string;
  blockReason?: 'workflow-busy' | 'not-crashed' | 'independent-node-round';
}


function createExecutors(): Map<string, NodeExecutor> {
  return new Map<string, NodeExecutor>([
    ['entry', new EntryExecutor()],
    ['output', new OutputExecutor()],
    ['agent', new AgentExecutor()],
    ['meeting', new MeetingExecutor()],
    ['note', new NoteExecutor()],
    ['human-gate', new HumanGateExecutor()],
  ]);
}

export function getActiveTradewindOrchestrator(identity?: TradewindExecutionIdentity | string): Orchestrator | null {
  return selectTradewindExecution(identity)?.orchestrator ?? null;
}

export function getActiveTradewindLoop(identity?: TradewindExecutionIdentity | string): LoopController | null {
  return selectTradewindExecution(identity)?.loop ?? null;
}

export function isTradewindExecutionRunning(identity?: TradewindExecutionIdentity | string): boolean {
  if (identity === undefined) return getTradewindExecutions().some(slotIsRunning);
  const slot = selectTradewindExecution(identity);
  return !!slot && slotIsRunning(slot);
}

export function getStartingTradewindExecution(identity?: TradewindExecutionIdentity | string) {
  const slot = selectTradewindExecution(identity);
  return slot?.starting ? { workflowId: slot.workflowId, startedAt: slot.startedAt } : null;
}

/** No identity is the process shutdown path. UI actions always pass the exact execution. */
export async function stopActiveTradewindExecution(identity?: TradewindExecutionIdentity | string): Promise<void> {
  const selected = identity === undefined ? getTradewindExecutions() : [selectTradewindExecution(identity)];
  const results = await Promise.allSettled(selected.filter((slot): slot is TradewindExecutionSlot => !!slot && slotIsRunning(slot))
    .map(async slot => {
      slot.cancelled = true;
      if (slot.loop) await slot.loop.stop();
      else if (slot.orchestrator) await slot.orchestrator.stop();
      await slot.whenStarted;
      if (slot.orchestrator?.isRunning()) await slot.orchestrator.stop();
    }));
  const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
  if (errors.length === 1) throw errors[0];
  if (errors.length) throw new AggregateError(errors, '停止信风执行失败');
}
export async function startTradewindExecution(input: StartTradewindInput | StartSavedTradewindInput): Promise<TradewindStartResult> {
  const slot = reserveTradewindExecution(input.dataDir, input.workflowId);
  try {
    // Reserve before reading the definition so deletion cannot race with a start using an old definition.
    const { graph, workflowName } = 'readDefinition' in input ? await input.readDefinition() : input;
    const executors = createExecutors();
    const mode: WorkflowMode = input.mode === 'auto' ? 'auto' : 'manual';
    if (input.profileId && mode !== 'auto') throw frameworkError({
      code: 'TRADEWIND_PROFILE_MODE_INVALID', kind: 'validation',
      message: '使用循环档案时必须显式选择 auto 无人值守模式', source: 'tradewind.execution', retryable: false,
    });
    const errors = await validateWorkflow(graph, input.dataDir, new Set(executors.keys()), mode);
    if (errors.length > 0) {
      const error = new Error('工作流校验未通过') as Error & { validationErrors?: unknown };
      error.validationErrors = errors;
      throw error;
    }

    let loopConfig = null;
    if (mode === 'auto' && input.profileId) {
      const profiles = await loadProfiles(input.dataDir, input.workflowId);
      const profile = findProfile(profiles, input.profileId);
      if (!profile) throw new Error(`档案不存在：${input.profileId}`);
      if (profile.cadence.kind !== 'relative') throw frameworkError({
        code: 'TRADEWIND_PROFILE_CADENCE_UNSUPPORTED', kind: 'validation',
        message: '当前循环执行仅支持 relative 相对间隔，absolute/tide 档案尚不能启动',
        source: 'tradewind.execution', retryable: false,
      });
      loopConfig = autoProfileToLoopConfig(profile);
    }

    if (slot.cancelled) throw frameworkError({ code: 'TRADEWIND_START_ABORTED', kind: 'conflict',
      message: '信风启动已被停止', source: 'tradewind.execution', retryable: false });
    if (loopConfig) {
      slot.loop = new LoopController({
        graph,
        dataDir: input.dataDir,
        workflowId: input.workflowId,
        executors,
        initialInput: input.initialInput,
        mode,
        loop: loopConfig,
        onLapStart: orchestrator => { slot.orchestrator = orchestrator; },
      });
      await slot.loop.start();
    } else {
      slot.loop = null;
      slot.orchestrator = new Orchestrator({
        graph,
        dataDir: input.dataDir,
        workflowId: input.workflowId,
        executors,
        initialInput: input.initialInput,
        mode,
        trigger: input.trigger,
      });
      await slot.orchestrator.start();
    }

    if (slot.cancelled) {
      await slot.orchestrator?.stop();
      throw frameworkError({ code: 'TRADEWIND_START_ABORTED', kind: 'conflict',
        message: '信风启动已被停止', source: 'tradewind.execution', retryable: false });
    }
    const result: TradewindStartResult = {
      workflowId: input.workflowId,
      workflowName: workflowName?.trim() || input.workflowId,
      executionId: slot.orchestrator?.getExecutionId() ?? '',
      runDir: slot.orchestrator?.getRunDir() ?? '',
      status: 'running',
      ...(slot.loop ? { loop: true as const } : {}),
    };
    pushExecutionLifecycle({ type: 'execution-started', ...result, trigger: input.trigger });
    return result;
  } catch (error) {
    if (slot.cancelled && error instanceof Error && error.name === 'AbortError') throw frameworkError({
      code: 'TRADEWIND_START_ABORTED', kind: 'conflict', message: '信风启动已被停止',
      source: 'tradewind.execution', retryable: false,
    }, { cause: error });
    throw error;
  } finally {
    finishTradewindStart(slot);
  }
}

export async function readTradewindRunRecovery(input: TradewindRecoveryIdentity): Promise<TradewindRunRecovery> {
  const { meta, recovery } = await readRecovery(input);
  const checkpoint = recovery?.checkpoint;
  if (!checkpoint) return { state: 'unavailable', canResume: false };
  const slot = selectTradewindExecution({ dataDir: input.dataDir, workflowId: input.workflowId });
  const blockReason = recovery.blocked ? 'independent-node-round'
    : slot && slotIsRunning(slot) ? 'workflow-busy' : meta.status !== 'crashed' ? 'not-crashed' : undefined;
  return { state: checkpoint.phase, canResume: checkpoint.phase === 'queued' && !blockReason,
    revision: checkpoint.revision, nodeId: checkpoint.nodeId, ...(blockReason ? { blockReason } : {}) };
}

export async function resumeTradewindExecution(input: TradewindRecoveryIdentity & {
  expectedCheckpointRevision: number;
  workflowName?: string;
}): Promise<TradewindStartResult> {
  const slot = reserveTradewindExecution(input.dataDir, input.workflowId, input.executionId);
  try {
    const { runDir, meta, recovery } = await readRecovery(input);
    if (!recovery || recovery.checkpoint.phase !== 'queued' || meta.status !== 'crashed') {
      throw recoveryError('TRADEWIND_RECOVERY_UNAVAILABLE', 'conflict', '信风运行当前没有可继续的交接检查点');
    }
    if (recovery.blocked) throw recoveryError('TRADEWIND_RECOVERY_INDEPENDENT_NODE_ROUND', 'conflict',
      '该运行包含独立的节点会话，当前无法从交接检查点安全继续');
    if (recovery.checkpoint.revision !== input.expectedCheckpointRevision) throw recoveryError(
      'TRADEWIND_RECOVERY_REVISION_CHANGED', 'conflict', '交接检查点已变化，请重新查看恢复状态');
    const executors = createExecutors();
    const route = handoffRecoveryPath(recovery.graph);
    const position = route?.indexOf(recovery.checkpoint.nodeId) ?? -1;
    if (!route || position < 1) throw recoveryError(
      'TRADEWIND_RECOVERY_GRAPH_INVALID', 'validation', '信风运行图快照缺少可继续的交接路径');
    const errors = await validateWorkflow(recovery.graph, input.dataDir, new Set(executors.keys()), recovery.checkpoint.mode, {
      agentBindingNodeIds: new Set(route.slice(position)),
    });
    if (errors.length) throw frameworkError({ code: 'TRADEWIND_RECOVERY_GRAPH_INVALID', kind: 'validation',
      message: '信风运行图快照未通过执行校验', source: 'tradewind.execution', retryable: false,
      details: { validationErrors: errors } });
    if (slot.cancelled) throw recoveryAborted();
    await prepareHandoffRecoveryTrace(runDir);
    if (slot.cancelled) throw recoveryAborted();
    const orchestrator = new Orchestrator({ graph: recovery.graph, dataDir: input.dataDir,
      workflowId: input.workflowId, executors, mode: recovery.checkpoint.mode, trigger: meta.trigger,
      resume: { meta, checkpoint: recovery.checkpoint } });
    slot.orchestrator = orchestrator;
    await orchestrator.start();
    if (slot.cancelled) {
      await orchestrator.stop();
      throw recoveryAborted();
    }
    const result: TradewindStartResult = { workflowId: input.workflowId,
      workflowName: input.workflowName?.trim() || input.workflowId, executionId: orchestrator.getExecutionId(),
      runDir: orchestrator.getRunDir(), status: 'running' };
    pushExecutionLifecycle({ type: 'execution-started', ...result, trigger: meta.trigger });
    return result;
  } catch (error) {
    if (slot.cancelled && error instanceof Error && error.name === 'AbortError') throw recoveryAborted();
    if (!slot.orchestrator?.isRunning()) slot.orchestrator = null;
    throw error;
  } finally {
    finishTradewindStart(slot);
  }
}

async function readRecovery(input: TradewindRecoveryIdentity) {
  for (const id of [input.workflowId, input.executionId]) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,159}$/.test(id)) throw recoveryError(
      'TRADEWIND_RECOVERY_IDENTITY_INVALID', 'validation', '信风运行身份无效');
  }
  try {
    let runDir = path.resolve(input.dataDir);
    for (const segment of ['tradewind', 'runs', input.workflowId, input.executionId]) {
      runDir = path.join(runDir, segment);
      if (!(await fs.lstat(runDir)).isDirectory()) throw recoveryError(
        'TRADEWIND_RECOVERY_ARCHIVE_INVALID', 'io', '信风运行归档目录无效');
    }
    const meta = await ArchiveManager.readMeta(runDir, input);
    const recovery = await loadHandoffRecovery(runDir, input);
    return { runDir, meta, recovery };
  } catch (error) {
    if (error instanceof FrameworkError) throw error;
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw recoveryError(
      'TRADEWIND_RECOVERY_NOT_FOUND', 'not_found', '信风运行归档不存在', error);
    throw recoveryError('TRADEWIND_RECOVERY_ARCHIVE_INVALID', 'io', '信风运行归档无法核验', error);
  }
}

function recoveryAborted() {
  return recoveryError('TRADEWIND_START_ABORTED', 'conflict', '信风恢复已被停止');
}

function recoveryError(code: string, kind: 'validation' | 'conflict' | 'io' | 'not_found', message: string, cause?: unknown) {
  return frameworkError({ code, kind, message, source: 'tradewind.execution', retryable: false },
    cause ? { cause } : undefined);
}
