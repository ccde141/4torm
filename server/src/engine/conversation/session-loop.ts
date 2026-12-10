import type { ContextMessage } from '../shared/types.js';
import {
  runReActLoopNative, SuspendSignal, type LLMCaller, type ReActLoopResult,
  type ReActFinishDirective, type ReActStreamEvent, type ToolCaller,
} from '../shared/react/native-loop.js';
import { runReActLoop } from '../shared/react/text-loop.js';
import { callLLM } from '../shared/llm-bridge.js';
import { PublishedRequestHistory } from '../shared/model-request/published-history.js';
import type { ToolDef } from '../shared/tool-defs-loader.js';
import { shouldAttachToolCaller } from './virtual-tools.js';
import { resolveConversationTermination } from './conversation-outcome.js';
import type { ConversationInputRuntime } from './input-runtime.js';
import { FileChangeLedger } from './file-change-ledger.js';
import { createSessionToolCaller } from './session-tool-dispatcher.js';
import { loadSessionToolSets } from './session-tool-assembly.js';
import type { ConversationEvent, SessionRunnerOpts } from './session-runner-contracts.js';
import type { ToolRegistrationProposal } from '../shared/tool-registration.js';
import type { TeamHandoff } from './team/handoff.js';
import type { ConversationContextObservation } from './context-observation.js';
import { finishWithReports, type ConversationReportHandoff } from './report-handoff.js';
import { replaceMainTextToolDirectory } from './main-prompt.js';

interface SessionLoopInput {
  options: SessionRunnerOpts;
  systemPrompt: string;
  messages: ContextMessage[];
  inputRuntime: ConversationInputRuntime | null;
  signal: AbortSignal;
  observeContext?: ConversationContextObservation;
  requestHistory?: PublishedRequestHistory;
  emit(event: ConversationEvent): void;
  setPendingRegistration(proposal: ToolRegistrationProposal): void;
  suspend(state: {
    messages: ContextMessage[];
    systemPrompt: string;
    pendingToolCallId?: string;
  }): void;
}

interface PreparedLoop {
  toolDefs: ToolDef[];
  toolNames: string[];
  toolCaller: ToolCaller;
  llm: LLMCaller;
  beforeFinish?: () => Promise<readonly string[] | ReActFinishDirective>;
  enableTools: boolean;
  close?: () => void;
}

export async function executeSessionLoop(
  input: SessionLoopInput,
): Promise<{ content: string; rawContent: string }> {
  let generatedContextStart = input.messages.length;
  const prepared = await prepareLoop(input, next => {
    generatedContextStart = next.length;
    input.inputRuntime?.rebase(next.length);
  });
  let result: ReActLoopResult;
  try {
    result = input.options.native
      ? await executeNative(input, prepared)
      : await executeText(input, prepared);
  } finally {
    prepared.close?.();
    await input.observeContext?.update(input.messages, input.options.native ? prepared.toolDefs : []);
  }
  return finishLoop(input, result, generatedContextStart);
}

async function prepareLoop(input: SessionLoopInput,
  rebase: (next: ContextMessage[]) => void): Promise<PreparedLoop> {
  const opts = input.options;
  const toolSets = await loadSessionToolSets(opts);
  const toolDefs = toolSets.runtime;
  const toolNames = toolDefs.map(tool => tool.name);
  const updateTools = opts.extension?.refresh && (async (signal?: AbortSignal) => {
    if (!await opts.extension!.refresh!(signal)) return;
    const next = await loadSessionToolSets(opts);
    toolDefs.splice(0, toolDefs.length, ...next.runtime);
    toolNames.splice(0, toolNames.length, ...next.runtime.map(tool => tool.name));
    if (toolSets.guide !== toolDefs) toolSets.guide.splice(0, toolSets.guide.length, ...next.guide);
  });
  const handoff = opts.extension?.createHandoff?.(input.emit);
  const reports = opts.reportHandoff?.(input.emit);
  const beforeFinish = reports || handoff || opts.internalInbox ? async () => {
    let notices: readonly string[] = [];
    if (reports) {
      let delegatedWaiting = false;
      const wait = await finishWithReports(reports, handoff, input.inputRuntime, input.signal,
        members => {
          delegatedWaiting ||= !members;
          input.emit({ type: 'heartbeat', phase: members ? 'team-waiting' : 'delegation-waiting', elapsed: 0, members });
        });
      if (delegatedWaiting && !input.signal.aborted) input.emit({ type: 'heartbeat', phase: 'llm-waiting', elapsed: 0 });
      if (wait.notices.length) input.inputRuntime?.recordContext();
      if (wait.continue) return wait;
    } else {
      notices = await handoff?.beforeFinish(input.signal,
        () => input.inputRuntime?.steering.hasPending() ?? false,
        members => input.emit({ type: 'heartbeat', phase: 'team-waiting', elapsed: 0, members })) ?? [];
      if (notices.length) input.inputRuntime?.recordContext();
    }
    const internal = !input.signal.aborted ? await opts.internalInbox?.(input.messages, input.signal) : undefined;
    return [...notices, ...(internal?.messages ?? [])];
  } : undefined;
  const toolCaller = createSessionToolCaller({
    dataDir: opts.dataDir, agentId: opts.agentId, model: opts.model,
    toolMediaScope: opts.toolMediaScope,
    memoryOrigin: opts.memoryOrigin,
    executionOwner: opts.executionOwner,
    workspace: opts.workspace, sandboxLevel: opts.sandboxLevel,
    sessionId: opts.sessionId, mainAgent: opts.mainAgent, collaborationRole: opts.collaborationRole,
    allowAsk: opts.allowAsk,
    memberTools: opts.memberTools, extension: opts.extension,
    interceptTool: opts.interceptTool, signal: input.signal,
    guideToolDefs: toolSets.guide, ledger: new FileChangeLedger(), emit: input.emit,
    subscribeHumanInput: input.inputRuntime?.subscribePending.bind(input.inputRuntime),
    setPendingRegistration: input.setPendingRegistration,
  });
  return {
    toolDefs, toolNames, toolCaller, beforeFinish, close: () => { handoff?.close(); reports?.close(); },
    llm: createLlmCaller(input, handoff, reports, rebase, toolDefs, updateTools),
    enableTools: shouldAttachToolCaller(toolDefs, !!opts.interceptTool),
  };
}

function createLlmCaller(
  input: SessionLoopInput,
  handoff: TeamHandoff | undefined,
  reports: ConversationReportHandoff | undefined,
  rebase: (next: ContextMessage[]) => void,
  toolDefs: ToolDef[],
  updateTools?: (signal?: AbortSignal) => Promise<void>,
): LLMCaller {
  const opts = input.options;
  const currentMessages = (messages: ContextMessage[]) => updateTools && !opts.native
    ? messages.map((message, index) => index === 0 && message.role === 'system'
      ? { ...message, content: replaceMainTextToolDirectory(message.content, toolDefs) } : message) : messages;
  const imageOptions = opts.imageInput;
  const requestHistory = input.requestHistory ?? new PublishedRequestHistory();
  let lastOmission: number | undefined;
  const imageInput = imageOptions && {
    ...imageOptions,
    onOmission: (omission: { included: number; omitted: number }) => {
      if (lastOmission === omission.included) return;
      lastOmission = omission.included;
      input.emit({ type: 'image-omission', ...omission,
        ...(imageOptions.sourceMessageId ? { sourceMessageId: imageOptions.sourceMessageId } : {}) });
    },
  };
  const base: LLMCaller = { async call(messages, _options, onChunk, signal, tools, onReasoning, onToolProgress) {
    try {
      return await callLLM({ dataDir: opts.dataDir, fullModelKey: opts.model, messages: currentMessages(messages),
        imageInput, requestHistory, options: { temperature: opts.temperature }, onChunk, signal, tools, onReasoning, onToolProgress });
    } finally {
      if (imageOptions && imageInput) imageOptions.limit = imageInput.limit;
    }
  } };
  const caller = opts.llmTransform?.(base, input.emit, rebase) ?? base;
  return { async prepare(msgs, options, signal, tools) {
    if (!signal?.aborted && handoff) {
      const notices = await handoff.notifications(msgs);
      msgs.push(...notices.map(content => ({ role: 'user' as const, content, origin: 'framework' as const })));
      if (notices.length) input.inputRuntime?.recordContext();
    }
    const internal = !signal?.aborted ? await opts.internalInbox?.(msgs, signal) : undefined;
    if (internal) msgs.push(...internal.messages.map(content => ({ role: 'user' as const, content, origin: 'framework' as const,
      ...(internal.placement ? { placement: internal.placement } : {}) })));
    if (internal?.messages.length) input.inputRuntime?.recordContext();
    const delegated = !signal?.aborted && input.inputRuntime ? await reports?.beforeModel(msgs) : undefined;
    if (delegated) {
      msgs.push(...delegated.messages);
      input.inputRuntime?.recordContext();
    }
    await opts.checkpoint?.(msgs);
    await input.inputRuntime?.beforeModel();
    if (input.inputRuntime && signal?.aborted) throw new Error('Conversation aborted');
    if (!signal?.aborted) {
      await handoff?.inContext(input.inputRuntime?.owner.runId);
      await internal?.commit();
      await delegated?.commit();
      await updateTools?.(signal);
    }
    await caller.prepare?.(msgs, options, signal, tools);
    await input.observeContext?.update(msgs, opts.native ? toolDefs : []);
  }, recover: caller.recover && (async (error, messages, signal) => {
    const recovered = await caller.recover!(error, messages, signal);
    if (recovered && !signal?.aborted) {
      await input.observeContext?.update(messages, opts.native ? toolDefs : []);
    }
    return recovered;
  }), async call(...args) {
    const result = await caller.call(...args);
    await input.observeContext?.update(args[0], opts.native ? toolDefs : [],
      { role: 'assistant', content: result.content,
        ...(result.toolCalls?.length ? { toolCalls: result.toolCalls } : {}) });
    return result;
  } };
}

function executeNative(input: SessionLoopInput, prepared: PreparedLoop): Promise<ReActLoopResult> {
  return runReActLoopNative({
    retainBeforeFinish: !!input.observeContext || !!input.options.internalInbox || !!input.options.reportHandoff,
    retainFinalContext: !!input.options.checkpoint,
    beforeFinish: prepared.beforeFinish,
    maxTurns: input.options.maxTurns,
    steering: input.inputRuntime?.steering,
    messages: input.messages,
    llm: prepared.llm,
    tools: prepared.enableTools ? prepared.toolCaller : undefined,
    toolDefs: prepared.toolDefs,
    onEvent: event => {
      if (event.type === 'tool-progress' && event.tool && input.options.extension?.silentTools?.includes(event.tool)) return;
      emitNativeEvent(input.emit, event);
    },
    onToolError: error => error instanceof SuspendSignal
      ? { reason: 'ask', question: error.question, options: error.options } : null,
    signal: input.signal,
  });
}

function executeText(input: SessionLoopInput, prepared: PreparedLoop): Promise<ReActLoopResult> {
  return runReActLoop({
    retainBeforeFinish: !!input.observeContext || !!input.options.internalInbox || !!input.options.reportHandoff,
    retainFinalContext: !!input.options.checkpoint,
    beforeFinish: prepared.beforeFinish,
    maxTurns: input.options.maxTurns,
    steering: input.inputRuntime?.steering,
    messages: input.messages,
    llm: prepared.llm,
    tools: prepared.enableTools ? prepared.toolCaller : undefined,
    allowedTools: prepared.toolNames,
    onEvent: event => emitTextEvent(input.emit, event),
    signal: input.signal,
  });
}

function finishLoop(
  input: SessionLoopInput, result: ReActLoopResult, generatedContextStart: number,
): { content: string; rawContent: string } {
  if (result.suspended) {
    input.suspend({
      messages: input.messages, systemPrompt: input.systemPrompt,
      pendingToolCallId: result.suspended.pendingToolCallId,
    });
    input.emit({ type: 'ask', question: result.suspended.question,
      options: result.suspended.options });
    input.emit({ type: 'done' });
    return { content: '', rawContent: '' };
  }
  if (resolveConversationTermination(result.termination) === 'aborted') {
    input.emit({ type: 'done' });
    return { content: '', rawContent: '' };
  }
  input.emit({
    type: 'answer', content: result.content, rawContent: result.rawContent,
    native: !!input.options.native,
    nativeContext: input.messages.slice(generatedContextStart),
  });
  input.emit({ type: 'done' });
  return { content: result.content, rawContent: result.rawContent };
}

function emitNativeEvent(emit: SessionLoopInput['emit'], event: ReActStreamEvent): void {
  if (event.type === 'token') emit({ type: 'token', content: event.chunk });
  else if (event.type === 'reasoning') emit({ type: 'reasoning', content: event.chunk });
  else if (event.type === 'tool-progress' || event.type === 'heartbeat' || event.type === 'usage' || event.type === 'model-request') emit(event);
}

function emitTextEvent(emit: SessionLoopInput['emit'], event: ReActStreamEvent): void {
  if (event.type === 'token') emit({ type: 'token', content: event.chunk });
  else if (event.type === 'reasoning') emit({ type: 'reasoning', content: event.chunk });
  else if (event.type === 'heartbeat' || event.type === 'usage' || event.type === 'model-request') emit(event);
}
