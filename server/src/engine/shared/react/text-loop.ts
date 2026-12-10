import { createAssistantContextMessage } from '../provider-messages.js';
/** Text-compatible ReAct loop using framework-owned JSON envelopes. */

import type { TokenUsage } from '../llm-bridge';
import { callPreparedModel } from './model-call.js';
import type { ToolImageRef } from '../types.js';
import {
  formatTextToolResult,
  parseTextToolResponse,
  type TextToolResponse,
} from '../text-tool-protocol.js';
import { TextToolStreamGate } from '../text-tool-stream-gate.js';
import { softClipText } from '../../../utils/soft-clip.js';
import { ToolCallRecovery, unexecutedToolCall } from '../tool-call-recovery.js';
import { applyPendingInput, skipTextTool } from './steering.js';
import {
  HEARTBEAT_INTERVAL_MS,
  MAX_TURNS,
  SuspendSignal,
  finishDirective,
  normalizeToolCallResult,
  type ReActLoopParams,
  type ReActLoopResult,
  type ToolCallRecord,
} from './native-loop.js';
import {
  abortedTermination,
  anomalyTermination,
  failedTermination,
  modelOutputLimitError,
  reactError,
  reactErrorData,
  succeededTermination,
  waitingTermination,
} from './outcome.js';

const CONTINUATION_HINT = [
  '[System: continuation]',
  'Continue exactly where the previous response was truncated.',
  'Do not repeat existing content or restart the answer.',
].join(' ');

const TOOL_RESULT_LIMIT = 6_000;
const TOOL_RESULT_HEAD = 2_500;
const TOOL_RESULT_TAIL = 2_500;

interface ContinuedResponse {
  content: string;
  truncated: boolean;
  reasoningContent?: string;
  reasoningEnvelope?: import('../types.js').ProviderReasoningEnvelope;
  modelHistoryState?: import('../types.js').ContextMessage['modelHistoryState'];
  failure?: { error: unknown };
}

function readablePartialOutput(content: string, parsed: TextToolResponse): string {
  if (parsed.kind !== 'final' || !content.trim()) return '';
  let visible = false;
  const gate = new TextToolStreamGate(() => { visible = true; });
  gate.push(content);
  if (visible) return content;
  // The gate holds ambiguous JSON/tool prefixes. Only a complete ordinary JSON
  // answer may be released without first recognizing natural-language output.
  const json = /^```json[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(content.trim())?.[1] ?? content;
  try { JSON.parse(json); return content; } catch { return ''; }
}

function trimToolResult(result: string): string {
  if (result.length <= TOOL_RESULT_LIMIT) return result;
  const head = softClipText(result, TOOL_RESULT_HEAD);
  const tail = softClipText(result, TOOL_RESULT_TAIL, 'tail');
  const omitted = result.length - head.length - tail.length;
  return `${head}\n\n[${omitted} characters omitted]\n\n${tail}`;
}

async function callModel(
  params: ReActLoopParams,
  onUsage: (usage: TokenUsage | undefined) => void,
  tokenGate: TextToolStreamGate,
  onPartial?: (chunk: string) => void,
) {
  const { llm, messages, onEvent, signal } = params;
  const result = await callPreparedModel(llm, messages, signal, {
    onChunk: chunk => { onPartial?.(chunk); tokenGate.push(chunk); },
    onReasoning: chunk => onEvent?.({ type: 'reasoning', chunk }), onEvent,
  });
  onUsage(result.usage);
  return result;
}

async function completeTruncatedResponse(
  params: ReActLoopParams,
  initial: Awaited<ReturnType<typeof callModel>>,
  onUsage: (usage: TokenUsage | undefined) => void,
  tokenGate: TextToolStreamGate,
): Promise<ContinuedResponse> {
  let content = initial.content;
  let reasoningContent = initial.reasoningContent ?? '';
  let reasoningEnvelope = initial.reasoningEnvelope;
  let modelHistoryState = initial.modelHistoryState;
  let fragment = initial.content;
  while (fragment.trim()) {
    if (params.signal?.aborted) return { content, truncated: true, failure: { error: params.signal.reason } };
    if (params.steering?.hasPending()) return { content, truncated: true };
    const answer = createAssistantContextMessage(content, undefined, reasoningContent, reasoningEnvelope, modelHistoryState);
    const hint = { role: 'user' as const, content: CONTINUATION_HINT };
    params.messages.push(answer, hint);
    let generated = '';
    try {
      const result = await callModel(params, onUsage, tokenGate, chunk => { generated += chunk; });
      fragment = result.content;
      content += result.content;
      reasoningContent += result.reasoningContent ?? '';
      if (result.reasoningEnvelope) reasoningEnvelope = reasoningEnvelope?.field === result.reasoningEnvelope.field
        ? { field: result.reasoningEnvelope.field, value: [...reasoningEnvelope.value, ...result.reasoningEnvelope.value] }
        : result.reasoningEnvelope;
      const nextState = result.modelHistoryState;
      if (nextState) {
        const previousField = nextState.chainId === modelHistoryState?.chainId ? modelHistoryState.reasoningField : undefined;
        modelHistoryState = !nextState.reasoningField && previousField
          ? { ...nextState, reasoningField: previousField } : nextState;
      }
      if (result.finishReason !== 'length') return { content, truncated: false, reasoningContent, reasoningEnvelope, modelHistoryState };
    } catch (error) {
      return { content: content + generated, truncated: true, failure: { error } };
    } finally {
      // Owner commits can append runtime facts after this temporary pair while the request awaits.
      for (const temporary of [answer, hint]) {
        const index = params.messages.indexOf(temporary);
        if (index >= 0) params.messages.splice(index, 1);
      }
    }
  }
  return { content, truncated: true, reasoningContent, reasoningEnvelope, modelHistoryState };
}

async function executeTool(
  params: ReActLoopParams,
  call: { name: string; arguments: Record<string, unknown> },
): Promise<{ result?: string; ok?: boolean; meta?: unknown; toolImages?: ToolImageRef[]; suspended?: ReActLoopResult['suspended'] }> {
  if (!params.tools) throw new Error(`Text tool call cannot run because tools are disabled: ${call.name}`);
  if (params.allowedTools && !params.allowedTools.includes(call.name)) {
    const result = `Error: tool is not authorized for this turn: ${call.name}`;
    params.onEvent?.({ type: 'tool-call', tool: call.name, args: call.arguments });
    params.onEvent?.({ type: 'tool-result', tool: call.name, result, ok: false });
    return { result, ok: false };
  }
  const args = call.arguments;
  params.onEvent?.({ type: 'tool-call', tool: call.name, args });
  const startedAt = Date.now();
  const heartbeat = params.onEvent ? setInterval(() => {
    params.onEvent?.({ type: 'heartbeat', phase: 'tool-exec', elapsed: Date.now() - startedAt });
  }, HEARTBEAT_INTERVAL_MS) : undefined;

  try {
    let callbackMeta: unknown;
    const output = normalizeToolCallResult(await params.tools.call(
      call.name, args, value => { callbackMeta = value; },
    ));
    const meta = output.meta === undefined ? callbackMeta : output.meta;
    params.onEvent?.({ type: 'tool-result', tool: call.name, result: output.result, ok: output.ok, meta,
      ...(output.toolImages?.length ? { toolImages: output.toolImages } : {}) });
    return { result: output.result, ok: output.ok, meta, toolImages: output.toolImages };
  } catch (error) {
    if (error instanceof SuspendSignal) {
      return { suspended: { question: error.question, options: error.options } };
    }
    const result = `Error: ${(error as Error).message}`;
    params.onEvent?.({ type: 'tool-result', tool: call.name, result, ok: false });
    return { result, ok: false };
  } finally {
    if (heartbeat) clearInterval(heartbeat);
  }
}

export async function runReActLoop(params: ReActLoopParams): Promise<ReActLoopResult> {
  const protocolRecovery = new ToolCallRecovery();
  const toolCalls: ToolCallRecord[] = [];
  const maxTurns = params.maxTurns ?? MAX_TURNS;
  let usage: TokenUsage | undefined;
  const recordUsage = (next: TokenUsage | undefined) => {
    usage = next;
    params.onEvent?.({ type: 'usage', usage: next ?? null });
  };

  for (let turn = 0; turn < maxTurns; turn++) {
    if (params.signal?.aborted) {
      return { content: '[Interrupted]', rawContent: '', toolCalls, turns: turn, usage, termination: abortedTermination() };
    }
    applyPendingInput(params);
    const tokenGate = new TextToolStreamGate(chunk => params.onEvent?.({ type: 'token', chunk }));
    let response: Awaited<ReturnType<typeof callModel>>;
    let reply: string;
    let truncated: boolean;
    let continuationFailure: ContinuedResponse['failure'];
    let streamedContent = '';
    try {
      response = await callModel(params, recordUsage, tokenGate, chunk => { streamedContent += chunk; });
      const completed: ContinuedResponse = response.finishReason === 'length'
        ? await completeTruncatedResponse(params, response, recordUsage, tokenGate)
        : { content: response.content, truncated: false };
      if (response.finishReason === 'length') response = { ...response,
        reasoningContent: completed.reasoningContent ?? response.reasoningContent,
        reasoningEnvelope: completed.reasoningEnvelope ?? response.reasoningEnvelope,
        modelHistoryState: completed.modelHistoryState ?? response.modelHistoryState };
      reply = completed.content;
      truncated = completed.truncated;
      continuationFailure = completed.failure;
    } catch (error) {
      recordUsage(undefined);
      const partial = readablePartialOutput(streamedContent, parseTextToolResponse(streamedContent));
      tokenGate.finish(!!partial);
      if (partial) params.messages.push({ role: 'assistant', content: partial });
      if (params.signal?.aborted) {
        return { content: partial || '[Interrupted]', rawContent: streamedContent,
          toolCalls, turns: turn, usage, termination: abortedTermination() };
      }
      const failure = reactError(error, reactErrorData(
        'MODEL_REQUEST_FAILED', 'provider', '模型请求失败', 'react.text.model',
      ));
      params.onEvent?.({ type: 'error', message: failure.message });
      return {
        content: partial || `[错误] ${failure.message}`,
        rawContent: streamedContent,
        toolCalls,
        turns: turn,
        usage,
        termination: failedTermination(failure),
      };
    }
    const parsed = parseTextToolResponse(reply);
    const partial = truncated || continuationFailure || params.signal?.aborted
      ? readablePartialOutput(reply, parsed) : '';
    if (continuationFailure || params.signal?.aborted) {
      recordUsage(undefined);
      tokenGate.finish(!!partial);
      if (partial) params.messages.push({ role: 'assistant', content: partial });
      if (params.signal?.aborted) return { content: partial || '[Interrupted]', rawContent: reply,
        toolCalls, turns: turn + 1, usage, termination: abortedTermination() };
      const failure = reactError(continuationFailure?.error, reactErrorData(
        'MODEL_REQUEST_FAILED', 'provider', '模型请求失败', 'react.text.model',
      ));
      params.onEvent?.({ type: 'error', message: failure.message });
      return { content: partial || `[错误] ${failure.message}`, rawContent: reply,
        toolCalls, turns: turn + 1, usage, termination: failedTermination(failure) };
    }
    // Limited protocol text is diagnostic material, never a delivered answer or executable call.
    if (!truncated || partial || params.steering?.hasPending()) {
      params.messages.push(createAssistantContextMessage(reply, undefined, response.reasoningContent,
        response.reasoningEnvelope, response.modelHistoryState));
    }
    if (params.steering?.hasPending()) {
      tokenGate.finish(truncated ? !!partial : parsed.kind === 'final');
      if (parsed.kind === 'tool-call') skipTextTool(params, parsed.name, toolCalls);
      continue;
    }
    if (truncated) {
      tokenGate.finish(!!partial);
      const failure = modelOutputLimitError('react.text.output');
      params.onEvent?.({ type: 'error', message: failure.message });
      return { content: partial || `[错误] ${failure.message}`, rawContent: reply,
        toolCalls, turns: turn + 1, usage, termination: failedTermination(failure) };
    }
    if (parsed.kind === 'final' && unexecutedToolCall(reply, new Set(params.allowedTools ?? []))) {
      tokenGate.finish(false);
      if (protocolRecovery.retry(params.messages, false)) continue;
      const failure = reactErrorData('MODEL_PROTOCOL_ERROR', 'protocol',
        '模型未能提交有效的工具调用，正文中的操作未执行', 'react.text.protocol');
      params.onEvent?.({ type: 'error', message: failure.message });
      return { content: `[错误] ${failure.message}`, rawContent: reply,
        toolCalls, turns: turn + 1, usage, termination: failedTermination(failure) };
    }
    if (parsed.kind === 'invalid') {
      tokenGate.finish(false);
      const failure = reactErrorData(
        'MODEL_PROTOCOL_ERROR', 'protocol', '模型返回了无效的工具调用格式', 'react.text.protocol',
      );
      params.onEvent?.({ type: 'error', message: failure.message });
      return {
        content: `[错误] ${failure.message}`,
        rawContent: reply,
        toolCalls,
        turns: turn + 1,
        usage,
        termination: failedTermination(failure),
      };
    }
    if (parsed.kind === 'final') {
      tokenGate.finish(true);
      // A complete text response is already in messages before the final/tool branch.
      // Completion hooks must observe that same record instead of appending a second copy.
      if (params.beforeFinish) {
        const { notices, continue: resume } = finishDirective(await params.beforeFinish());
        if (params.signal?.aborted) return { content: '[Interrupted]', rawContent: '', toolCalls,
          turns: turn + 1, usage, termination: abortedTermination() };
        if (resume || notices.length || params.steering?.hasPending()) {
          params.messages.push(...notices.map(content => ({ role: 'user' as const, origin: 'framework' as const, content })));
          continue;
        }
      }
      return { content: parsed.content, rawContent: reply, toolCalls, turns: turn + 1, usage, termination: succeededTermination() };
    }
    tokenGate.finish(false);

    const execution = await executeTool(params, parsed);
    if (execution.suspended) {
      return {
        content: '', rawContent: reply, toolCalls, turns: turn + 1, usage,
        suspended: execution.suspended, termination: waitingTermination(),
      };
    }
    const result = execution.result ?? '';
    toolCalls.push({
      tool: parsed.name,
      args: parsed.arguments,
      result,
      meta: execution.meta,
      ...(execution.toolImages?.length ? { toolImages: execution.toolImages } : {}),
    });
    params.messages.push({
      role: 'user',
      content: formatTextToolResult(parsed.name, trimToolResult(result), execution.ok ?? true),
      ...(execution.toolImages?.length ? { toolImages: execution.toolImages } : {}),
    });
  }

  const failure = reactErrorData(
    'REACT_TURN_LIMIT', 'protocol', `工具循环达到 ${maxTurns} 轮上限`, 'react.text.loop',
  );
  params.onEvent?.({ type: 'error', message: failure.message });
  return {
    content: `[错误] ${failure.message}`,
    rawContent: '',
    toolCalls,
    turns: maxTurns,
    usage,
    termination: anomalyTermination(failure),
  };
}
