import { withAgentActivity } from '../../../engine/shared/agent-activity.js';
import { logModelDiagnostic } from '../../../config/developer-mode.js';
import type { LoadedAgent } from '../../../engine/shared/agent-loader.js';
import { resolveNativeMode } from '../../../engine/shared/llm-bridge.js';
import { frameworkTransportErrorFromUnknown } from '../../../engine/shared/framework-error-transport.js';
import { saveSession, type ConvectionSessionData, type ConvectionMessage } from '../infrastructure/session-store.js';
import { runConvectionReAct, type AgentReActResult, type ConvectionReActEvent } from './convection-react-adapter.js';
import { appendConvectionReasoning, buildConvectionMessage } from './convection-reasoning.js';
import { resolveConvectionContent } from './convection-outcome.js';
import { runConvectionReActNative } from './native-adapter.js';
import { buildAgentMessages } from './participant-context.js';
import { runParticipantSequence } from './participant-sequence.js';
import { createConvectionCompactionCaller } from './compaction-caller.js';
import { loadRequiredAgent, loadRoundAgents, roundAgent, type RoundAgentSnapshot } from './round-agent-snapshot.js';
import { recordPublicUsage } from './session-view.js';
import type { ConvectionEventSink, ConvectionStreamEvent } from './stream-events.js';
import { withConvectionModelUsage } from './model-usage.js';
import { ConvectionParticipantDisplay } from './participant-display.js';
import { convectionParticipantModelContext } from './participant-model-context.js';

export async function handleSpeak(
  dataDir: string,
  session: ConvectionSessionData,
  humanMessage: string,
  emit?: ConvectionEventSink,
  signal?: AbortSignal,
  runId?: string,
  onPlan?: () => void,
  pauseRequested?: () => boolean,
): Promise<void> {
  if (session.publicExecutionDraft) {
    session.publicMessages.push({ ...session.publicExecutionDraft,
      execution: { status: 'stopped', message: '上次执行中断，以下保留已接收的过程。' } });
    session.publicExecutionDraft = undefined;
  }
  // 人类输入已开启新一轮；即使压缩前进程退出，也不展示上一轮的最近请求。
  session.publicLatestTokenUsage = undefined;
  session.compactionNotice = undefined;
  session.compactionProgress = undefined;
  if (humanMessage) session.publicMessages.push({ speaker: '人类', content: humanMessage, timestamp: Date.now(),
    ...(runId ? { runId } : {}) });
  await saveSession(dataDir, session);
  if (humanMessage) emit?.({ type: 'input-accepted' });
  onPlan?.();
  const agents = await loadRoundAgents(dataDir,
    [...session.participantAgentIds, session.chairAgentId]);
  await saveSession(dataDir, session);
  emit?.({ type: 'usage', usage: null });
  await withConvectionModelUsage(dataDir, session, 'public', emit,
    observed => runSequence({ dataDir, session, agents, emit: observed, signal, runId }, onPlan, pauseRequested));
  await saveSession(dataDir, session);
}

interface SequenceContext {
  dataDir: string;
  session: ConvectionSessionData;
  agents: RoundAgentSnapshot;
  emit?: ConvectionEventSink;
  signal?: AbortSignal;
  runId?: string;
}

async function runSequence(context: SequenceContext, onPlan?: () => void, pauseRequested?: () => boolean): Promise<void> {
  const { dataDir, session, agents, emit, signal } = context;
  const plan = session.runPlan;
  const ids = plan ? plan.steps.slice(plan.currentStepIndex).map(step => step.agentId) : session.participantAgentIds;

  async function commitSeat(state: 'completed' | 'failed' | 'skipped') {
    if (plan) {
      plan.steps[plan.currentStepIndex].state = state;
      plan.currentStepIndex++;
      plan.roundIndex = plan.steps[plan.currentStepIndex]?.roundIndex ?? plan.totalRounds;
    }
    await saveSession(dataDir, session);
    onPlan?.();
  }

  await runParticipantSequence({
    participantIds: ids, signal,
    begin: async () => {
      if (!plan) return true;
      if (pauseRequested?.()) return false;
      plan.steps[plan.currentStepIndex].state = 'speaking';
      await saveSession(dataDir, session);
      onPlan?.();
      return !signal?.aborted;
    },
    execute: async agentId => {
      if (!session.participantAgentIds.includes(agentId)) return { state: 'skipped' as const };
      const event = await executeParticipant(context, agentId);
      return event ? { state: 'completed' as const, event } : { state: 'aborted' as const };
    },
    commit: async (_id, result) => {
      if (result.state === 'aborted') return;
      await commitSeat(result.state);
      if (result.state === 'completed') emit?.(result.event);
    },
    reportFailure: async (agentId, error) => {
      const failure = frameworkTransportErrorFromUnknown(error, 'convection.participant');
      emit?.({ type: 'agent-failed', agentId, label: agents.get(agentId)?.name ?? agentId,
        message: failure.message, code: failure.code, kind: failure.kind });
      await commitSeat('failed');
    },
  });
}

async function executeParticipant(context: SequenceContext, agentId: string): Promise<ConvectionStreamEvent | undefined> {
  const { dataDir, session, agents, emit } = context;
  const agent = roundAgent(agents, agentId);
  emit?.({ type: 'agent-start', agentId, label: agent.name });
  const native = (await resolveNativeMode(dataDir, agent.model)).native;
  logModelDiagnostic(`[convection] ${agent.name} (${agent.model}) → tools=${native ? 'structured' : 'text'}`);
  const execution = await withAgentActivity(agentId, 'convection', () => (
    runParticipantModel(context, agent, native)
  ));
  return persistParticipantResult(session, agent, execution.result, execution.reasoning, context.runId,
    execution.compactions, execution.displayContent, execution.modelContent);
}

async function runParticipantModel(
  context: SequenceContext,
  agent: LoadedAgent,
  native: boolean,
): Promise<{ result: AgentReActResult; reasoning: string;
  compactions: NonNullable<ConvectionMessage['compactions']>; displayContent: string; modelContent?: string }> {
  const { dataDir, session, agents, emit, signal, runId } = context;
  const display = new ConvectionParticipantDisplay(agent, runId);
  const compactionEvents: ConvectionEventSink = event => {
    if (event.type === 'compact-done' && event.summary) {
      const boundary = display.boundary({ id: event.id, summary: event.summary });
      display.compactions.push(boundary);
      emit?.({ ...event, agentId: agent.id, boundary });
    } else emit?.(event);
  };
  const forward = (event: ConvectionReActEvent) => {
    display.receive(event);
    if (event.type === 'usage') {
      emit?.({ type: 'usage', usage: session.publicLatestTokenUsage ?? null });
      return;
    }
    forwardParticipantEvent(event, agent.id, emit);
  };
  const built = await buildAgentMessages(dataDir, session, agent, native, agents);
  const chair = await loadRequiredAgent(dataDir, session.chairAgentId);
  const projection = convectionParticipantModelContext(createConvectionCompactionCaller({ dataDir, session, agent, chair,
    messages: built.messages, kind: 'public', emit: compactionEvents,
    displayDraft: (compaction, modelContent) => display.snapshot(compaction, modelContent) }),
    built.messages, () => session.publicMessages.length);
  const common = { dataDir, model: built.agent.model, temperature: built.agent.temperature,
    agentId: agent.id, sessionId: session.id, label: built.agent.name,
    messages: built.messages, onEvent: forward, signal,
    llm: projection.llm,
    onUsage: async (usage: import('../../../engine/shared/llm-bridge.js').TokenUsage | null) => {
      recordPublicUsage(session, usage);
      await saveSession(dataDir, session);
    } };
  try {
    const result = native
      ? await runConvectionReActNative({ ...common, toolDefs: built.toolDefs })
      : await runConvectionReAct({ ...common, allowedTools: built.toolDefs.map(tool => tool.name) });
    if (native && result.toolCalls.length && result.termination.status === 'succeeded') {
      result.cleanContent = projection.finalAnswer();
    }
    const modelContent = projection.project(display.compactions.length > 0);
    if (result.termination.status === 'aborted') await display.preserve(dataDir, session, undefined, true, modelContent);
    else resolveConvectionContent(result.cleanContent, result.termination);
    return { result, reasoning: display.reasoning, compactions: display.compactions,
      displayContent: display.content, modelContent };
  } catch (error) {
    await display.preserve(dataDir, session, error, signal?.aborted, projection.project(display.compactions.length > 0));
    throw error;
  }
}

function forwardParticipantEvent(
  event: ConvectionReActEvent,
  agentId: string,
  emit?: ConvectionEventSink,
): void {
  if (!emit) return;
  if (event.type === 'model-request' && event.request) emit({ type: 'model-request', request: event.request });
  else if (event.type === 'token') emit({ type: 'token', agentId, label: event.label, chunk: event.chunk! });
  else if (event.type === 'reasoning') emit({ type: 'reasoning', agentId, label: event.label, chunk: event.chunk! });
  else if (event.type === 'tool-progress' && event.argumentChars !== undefined && event.elapsed !== undefined) {
    emit({ type: 'tool-progress', agentId, label: event.label, tool: event.tool,
      argumentChars: event.argumentChars, elapsed: event.elapsed });
  }
  else if (event.type === 'tool-call') emit({ type: 'tool-call', agentId, label: event.label,
    tool: event.tool!, args: event.args! });
  else if (event.type === 'tool-result') emit({ type: 'tool-result', agentId, label: event.label,
    tool: event.tool!, result: event.result!,
    ...(event.toolImages?.length ? { toolImages: event.toolImages } : {}),
    ...(event.ok !== undefined ? { ok: event.ok } : {}) });
  else if (event.type === 'heartbeat') emit({ type: 'heartbeat', agentId, label: event.label,
    phase: event.phase!, elapsed: event.elapsed! });
}

function persistParticipantResult(
  session: ConvectionSessionData,
  agent: LoadedAgent,
  result: AgentReActResult,
  reasoning: string,
  runId?: string,
  compactions?: ConvectionMessage['compactions'], displayContent?: string, modelContent?: string,
): ConvectionStreamEvent | undefined {
  const content = resolveConvectionContent(result.cleanContent, result.termination);
  if (!content) return;
  session.publicExecutionDraft = undefined;
  session.publicMessages.push({ ...buildConvectionMessage({
    agentId: agent.id, speaker: agent.name, content, timestamp: Date.now(),
    rawContent: result.rawContent || undefined, reasoning: reasoning || undefined,
    ...(typeof modelContent === 'string' ? { modelContent } : {}),
    toolCalls: result.toolCalls,
    compactions, displayContent,
  }), ...(runId ? { runId } : {}) });
  return { type: 'agent-done', agentId: agent.id, label: agent.name, content,
    rawContent: result.rawContent, reasoning: reasoning || undefined, toolCalls: result.toolCalls,
    ...(compactions?.length ? { compactions, displayContent } : {}) };
}
