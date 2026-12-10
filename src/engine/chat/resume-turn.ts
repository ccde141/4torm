import type { ChatSession } from '../../store/chat';
import { TitleCompletion } from '../../store/session-naming';
import type { Agent, ChatMessage } from '../../types';
import type { TaskBoard } from '../../utils/taskboard';
import { streamUrl } from '../../lib/apiBase';
import { MonsoonMessageProjection } from './monsoon-projection';
import { inspectQuietTurn, recoverMonsoonInterruption } from './run-reconciliation';
import { readMonsoonEvents, type MonsoonBrowserEvent } from './sse-events';
import { clearStreamProgress, retainStopped } from './stream-retention';
import { StreamTerminal } from './stream-terminal';
import { findLatestAnswerableAsk } from './pending-ask';
import { applyStreamProjectionEffects, createStreamFlusher, type StreamFlusher } from './stream-publication';

export interface ResumeTurnInput {
  sessionId: string;
  agent: Agent;
  model: string;
  askMessageId: string;
  waitingRunId: string;
  answer: string;
}

export interface ResumeTurnPorts {
  request: typeof fetch;
  loadSession(sessionId: string): Promise<ChatSession | null>;
  begin(abort: () => void, messages: ChatMessage[]): void;
  emit(messages: ChatMessage[]): void;
  bufferedMessages(): ChatMessage[] | undefined;
  isAbandoned(): boolean;
  saveSession(session: ChatSession): Promise<ChatSession>;
  refreshSessions(agent: Agent): void;
  applyTaskboard(board: TaskBoard | null): void;
  generateMessageId(): string;
  nameSession(sessionId: string): Promise<void>;
  errorMessage(detail: string): string;
  saveFailureMessage(detail: string): string;
  persistenceError(detail: string): void;
  syncLatest?(messages: ChatMessage[]): void;
  accepted?(): void;
  rejected?(detail: string): void;
  uncertain?(detail: string): void;
  finalize(completed: boolean): void;
  onCompaction?(event: MonsoonBrowserEvent): void;
}

interface ResumeState {
  session: ChatSession;
  controller: AbortController;
  assistantId: string;
  answered: ChatMessage[];
  messages: ChatMessage[];
  projection: MonsoonMessageProjection;
  terminal: StreamTerminal;
  title: TitleCompletion;
  flusher: StreamFlusher;
  accepted: boolean;
  completeStream: boolean;
}

class ReplyRejectedError extends Error {}
export async function resumeMonsoonTurn(
  input: ResumeTurnInput,
  ports: ResumeTurnPorts,
): Promise<void> {
  const session = await ports.loadSession(input.sessionId);
  if (!session) {
    ports.persistenceError('会话不存在或已删除');
    ports.rejected?.('会话不存在或已删除');
    return;
  }
  const ask = findLatestAnswerableAsk(session.messages);
  if (session.agentId !== input.agent.id || ask?.id !== input.askMessageId
    || ask.runId !== input.waitingRunId) {
    ports.syncLatest?.(session.messages);
    ports.rejected?.('目标提问已更新，请查看当前会话');
    return;
  }
  const state = startTurn(input, session, ports);
  let recovered = false;
  try {
    const response = await requestReply(input, state, ports.request);
    await consumeReply(input, response, state, ports);
    await persistCompleted(input, state, ports);
  } catch (error) {
    recovered = await handleFailure(error, input, state, ports);
  } finally {
    if (recovered) ports.finalize(true);
    else await finishTurn(input, state, ports);
  }
}
function startTurn(input: ResumeTurnInput, session: ChatSession, ports: ResumeTurnPorts): ResumeState {
  const answered = session.messages.map(message => message.id === input.askMessageId && message.ask
    ? { ...message, ask: { ...message.ask, reply: input.answer } } : message);
  const controller = new AbortController();
  ports.begin(() => controller.abort(), answered);
  const assistantId = ports.generateMessageId();
  const phaseStartedAt = Date.now();
  const placeholder: ChatMessage = {
    id: assistantId, inputRunId: assistantId, role: 'assistant', content: '',
    runCommitted: false,
    timestamp: new Date(phaseStartedAt).toISOString(), agentId: input.agent.id,
    streamingPhase: 'llm-waiting', phaseStartedAt, phaseElapsed: 0,
  };
  const messages = [...answered, placeholder];
  ports.emit(messages);
  return {
    session, controller, assistantId, answered, messages,
    projection: new MonsoonMessageProjection(messages, assistantId, input.agent.id,
      ports.generateMessageId),
    terminal: new StreamTerminal(), title: new TitleCompletion(),
    flusher: createStreamFlusher(ports.emit),
    accepted: false, completeStream: false,
  };
}
function acceptReply(input: ResumeTurnInput, state: ResumeState, ports: ResumeTurnPorts): void {
  state.accepted = true;
  state.answered = markAskAnswered(state.answered, input.askMessageId, input.answer);
  state.messages = markAskAnswered(state.messages, input.askMessageId, input.answer);
  state.projection = new MonsoonMessageProjection(state.messages, state.assistantId,
    input.agent.id, ports.generateMessageId);
  state.projection.acceptHumanInput();
  state.messages = state.projection.messages;
  state.flusher.update(state.messages, 'immediate');
  ports.accepted?.();
}
async function requestReply(
  input: ResumeTurnInput,
  state: ResumeState,
  request: typeof fetch,
): Promise<Response> {
  const response = await request(streamUrl('/api/conversation/reply'), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sessionId: input.sessionId, answer: input.answer, inputRunId: state.assistantId,
      expectedWaitingRunId: input.waitingRunId,
    }),
    signal: state.controller.signal,
  });
  if (!response.ok) throw new ReplyRejectedError(await response.text().catch(() => '未知错误'));
  return response;
}

async function consumeReply(
  input: ResumeTurnInput,
  response: Response,
  state: ResumeState,
  ports: ResumeTurnPorts,
): Promise<void> {
  const refresh = () => ports.refreshSessions(input.agent);
  const inspectIdle = inspectQuietTurn(input.sessionId, state.assistantId, ports.request);
  for await (const event of readMonsoonEvents(response.body, inspectIdle)) {
    ports.onCompaction?.(event);
    if (event.type === 'reply-accepted') {
      if (state.accepted || event.waitingRunId !== input.waitingRunId
        || event.answer !== input.answer) throw new Error('季风回复确认与当前提问不匹配');
      acceptReply(input, state, ports);
      continue;
    }
    state.title.observe(event.type);
    state.terminal.observe(event.type, event.status);
    if (event.type === 'error') {
      const detail = String(event.message || '执行失败');
      if (!state.accepted) throw new ReplyRejectedError(detail);
      throw new Error(detail);
    }
    const effect = state.projection.apply(event);
    state.messages = state.projection.messages;
    applyStreamProjectionEffects(state.session, event, effect, refresh, ports.applyTaskboard);
    if (effect.flush) state.flusher.update(state.messages, effect.flush);
  }
  if (!state.accepted) throw new Error('未收到季风回复接收确认');
  state.terminal.assertClosed(state.controller.signal.aborted);
  state.completeStream = !state.controller.signal.aborted && !state.terminal.aborted;
  state.flusher.finish(state.messages);
}

async function persistCompleted(
  input: ResumeTurnInput,
  state: ResumeState,
  ports: ResumeTurnPorts,
): Promise<void> {
  if (ports.isAbandoned()) return;
  try {
    state.session = await ports.saveSession(withMessages(state, state.messages, input.model));
    ports.refreshSessions(input.agent);
    if (state.title.ready(state.controller.signal.aborted)) scheduleNaming(input, ports);
  } catch (error) {
    state.title.observe('error');
    const message = assistantMessage(input.agent.id, ports.generateMessageId(),
      ports.saveFailureMessage(errorText(error)));
    ports.emit([...state.messages, message]);
    ports.persistenceError(errorText(error));
  }
}

async function handleFailure(
  error: unknown,
  input: ResumeTurnInput,
  state: ResumeState,
  ports: ResumeTurnPorts,
): Promise<boolean> {
  state.title.observe('error');
  state.flusher.finish(state.messages);
  if (state.controller.signal.aborted && !state.accepted) {
    state.messages = state.session.messages;
    ports.emit(state.messages);
    return false;
  }
  if (state.controller.signal.aborted || ports.isAbandoned()) return false;
  if (error instanceof ReplyRejectedError) {
    const latest = await ports.loadSession(input.sessionId).catch(() => null);
    state.messages = latest?.messages ?? state.session.messages;
    ports.emit(state.messages);
    ports.syncLatest?.(state.messages);
    ports.rejected?.(error.message);
    return false;
  }
  const resolved = await recoverMonsoonInterruption(state.session, state.assistantId, error, ports.request);
  if (state.controller.signal.aborted || ports.isAbandoned()) return false;
  const recoveredAsk = resolved.snapshot?.messages.find(message => message.id === input.askMessageId)?.ask;
  if (resolved.snapshot && (state.accepted || (recoveredAsk?.answered && recoveredAsk.reply === input.answer))) {
    state.messages = resolved.snapshot.messages;
    ports.emit(state.messages);
    if (!state.accepted) ports.accepted?.();
    ports.refreshSessions(input.agent);
    return true;
  }
  if (!state.accepted) {
    state.messages = state.session.messages;
    ports.emit(state.messages);
    ports.uncertain?.(resolved.detail);
    return false;
  }
  if (resolved.stopped) {
    state.messages = retainStopped(state.messages, state.assistantId);
    ports.emit(state.messages);
    await persistCompleted(input, state, ports);
    return false;
  }
  const buffered = (ports.bufferedMessages() ?? state.answered).map(message =>
    message.id === state.assistantId ? clearStreamProgress(message) : message);
  const message = assistantMessage(input.agent.id, ports.generateMessageId(),
    ports.errorMessage(resolved.detail));
  state.messages = [...buffered, message];
  ports.emit(state.messages);
  if (ports.isAbandoned()) return false;
  try { state.session = await ports.saveSession(withMessages(state, state.messages, input.model)); }
  catch (saveError) { ports.persistenceError(errorText(saveError)); }
  return false;
}

async function finishTurn(
  input: ResumeTurnInput,
  state: ResumeState,
  ports: ResumeTurnPorts,
): Promise<void> {
  if (state.controller.signal.aborted && !ports.isAbandoned()) {
    if (!state.accepted) { ports.finalize(false); return; }
    state.messages = retainStopped(state.messages, state.assistantId);
    ports.emit(state.messages);
    try { state.session = await ports.saveSession(withMessages(state, state.messages, input.model)); }
    catch (error) { ports.persistenceError(errorText(error)); }
  }
  ports.finalize(state.title.ready(state.controller.signal.aborted));
}

function markAskAnswered(messages: ChatMessage[], id: string, answer: string): ChatMessage[] {
  return messages.map(message => message.id === id && message.ask
    ? { ...message, ask: { ...message.ask, answered: true, reply: answer } }
    : message);
}

function withMessages(state: ResumeState, messages: ChatMessage[], model?: string): ChatSession {
  const finalized = messages.map(message => message.id === state.assistantId
    ? { ...message, runCommitted: state.completeStream } : message);
  return { ...state.session, messages: finalized, ...(model ? { model } : {}) };
}

function assistantMessage(agentId: string, id: string, content: string): ChatMessage {
  return { id, role: 'assistant', content, timestamp: new Date().toISOString(), agentId };
}

function scheduleNaming(input: ResumeTurnInput, ports: ResumeTurnPorts): void {
  void ports.nameSession(input.sessionId).then(() => ports.refreshSessions(input.agent))
    .catch(error => ports.persistenceError(`自动命名失败：${errorText(error)}`));
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
