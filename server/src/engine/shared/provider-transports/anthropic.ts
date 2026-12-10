import type { ContextMessage, ProviderReasoningEnvelope } from '../types.js';
import { imageIdentity } from '../model-request/image-identity.js';
import type { ToolDef } from '../tool-defs-loader.js';
import { providerRequestHeaders } from '../../../model-runtime/providers/runtime-fetch.js';
import { providerHost } from '../../../model-runtime/providers/host.js';
import { mergeCustomRequestParameters } from '../../../model-runtime/providers/custom-request-parameters.js';
import { mapAnthropicTools } from './anthropic-tools.js';
import { placeFrameworkReferences } from '../model-request/reference-placement.js';
import { normalizeSystemMessages } from '../system-messages.js';
import { parseAnthropicUsage } from './anthropic-usage.js';
import { providerHttpError } from '../provider-request-error.js';
import { frameworkError } from '../framework-error.js';
import { translateReasoningHistory } from '../../../model-runtime/providers/reasoning-history.js';
import {
  completeHistoricalToolNameMap,
  downgradeIncompleteNativeToolHistory,
  encodeNativeToolHistoryForText,
  restoreTextToolHistory,
} from '../model-request/tool-history.js';

interface AnthropicRequestInput {
  modelHistoryState?: import('../../../model-runtime/contracts/reasoning-state.js').ModelHistoryState;
  baseUrl: string;
  apiKey?: string;
  customHeaders?: Record<string, string>;
  customRequestParameters?: unknown;
  model: string;
  messages: ContextMessage[];
  tools?: ToolDef[];
  historyToolTransport?: 'native' | 'text';
  stream: boolean;
  maxTokens: number;
  temperature?: number;
  preferBody?: boolean;
}

interface AnthropicRequest {
  url: string;
  headers: Record<string, string>;
  body: Record<string, any>;
  nameMap: Map<string, string>;
}

type ContentBlock = Record<string, unknown>;
const ADAPTIVE_OPT_IN_MODELS = new Set([
  'claude-opus-4-6', 'claude-opus-4-7', 'claude-opus-4-8', 'claude-sonnet-4-6',
]);

export interface AnthropicResult {
  content: string;
  reasoningContent?: string;
  reasoningEnvelope?: ProviderReasoningEnvelope;
  finishReason: 'stop' | 'length' | 'tool_calls' | null;
  usage?: { promptTokens: number; completionTokens: number; totalTokens: number };
  usageComplete?: boolean;
  toolCalls?: Array<{ id: string; name: string; arguments: string }>;
}

export function buildAnthropicRequest(input: AnthropicRequestInput): AnthropicRequest {
  const { tools, nameMap, forwardMap } = mapAnthropicTools(input.tools ?? []);
  const ordered = normalizeSystemMessages(placeFrameworkReferences(input.messages));
  const nativeHistory = input.historyToolTransport ? input.historyToolTransport === 'native' : tools.length > 0;
  const history = nativeHistory
    ? restoreTextToolHistory(ordered)
    : encodeNativeToolHistoryForText(ordered, forwardMap);
  const historyNames = nativeHistory
    ? completeHistoricalToolNameMap(history, forwardMap)
    : forwardMap;
  const safeHistory = nativeHistory
    ? downgradeIncompleteNativeToolHistory(history, historyNames)
    : history;
  const { system, messages } = mapMessages(translateReasoningHistory(safeHistory, input.modelHistoryState), historyNames);
  const headers = Object.fromEntries(providerRequestHeaders(input, 'anthropic-messages',
    { 'Content-Type': 'application/json' }));

  const body: Record<string, unknown> = {
    model: input.model,
    messages,
    max_tokens: input.maxTokens,
    stream: input.stream,
  };
  if (system) body.system = system;
  if (tools.length) body.tools = tools;

  const configuredBody = mergeCustomRequestParameters(body, input.customRequestParameters);
  applyGenerationDefaults(configuredBody, input, headers['anthropic-version'] ?? '');
  return { url: messagesUrl(input.baseUrl), headers, body: configuredBody, nameMap };
}

function applyGenerationDefaults(body: Record<string, unknown>, input: AnthropicRequestInput, version: string): void {
  const adaptive = ADAPTIVE_OPT_IN_MODELS.has(input.model)
    && /^https:\/\//i.test(input.baseUrl) && providerHost(input.baseUrl) === 'api.anthropic.com';
  const fixedSampling = version >= '2026-10-21' || input.model === 'claude-opus-4-7' || input.model === 'claude-opus-4-8';
  const topP = body.top_p;
  const compatibleTopP = !Object.hasOwn(body, 'top_p') || (version < '2026-10-21'
    && (fixedSampling ? topP === 0.99 : typeof topP === 'number' && topP >= 0.95 && topP <= 1));
  if (adaptive && !input.preferBody && !Object.hasOwn(body, 'thinking')
    && !Object.hasOwn(body, 'temperature') && !Object.hasOwn(body, 'top_k') && compatibleTopP) {
    body.thinking = { type: 'adaptive', display: 'summarized' };
  }
  const mode = isContentBlock(body.thinking) ? body.thinking.type : undefined;
  const allowDefaultSampling = !adaptive || (!fixedSampling && mode !== 'adaptive' && mode !== 'enabled');
  if (allowDefaultSampling && input.temperature !== undefined && !Object.hasOwn(body, 'temperature')
    && (!adaptive || !Object.hasOwn(body, 'top_p'))) {
    body.temperature = input.temperature;
  }
}

function messagesUrl(baseUrl: string): string {
  const clean = baseUrl.replace(/\/+$/, '');
  return clean.endsWith('/messages') ? clean : `${clean}/messages`;
}

function mapMessages(messages: ContextMessage[], forwardMap: Map<string, string>) {
  const system = messages.filter(message => message.role === 'system')
    .map(message => message.content).filter(Boolean).join('\n\n');
  const mapped: Array<{ role: 'user' | 'assistant'; content: ContentBlock[] }> = [];

  for (const message of messages) {
    if (message.role === 'system') continue;
    const next = mapMessage(message, forwardMap);
    const previous = mapped.at(-1);
    if (previous?.role === next.role) previous.content.push(...next.content);
    else mapped.push(next);
  }
  return { system, messages: mapped };
}

function mapMessage(
  message: ContextMessage,
  forwardMap: Map<string, string>,
): { role: 'user' | 'assistant'; content: ContentBlock[] } {
  if (message.role === 'tool') {
    if (!message.toolCallId) throw new Error('Anthropic 工具结果缺少 toolCallId');
    return {
      role: 'user',
      content: [{
        type: 'tool_result', tool_use_id: message.toolCallId,
        content: message.images?.length
          ? [{ type: 'text', text: message.content }, ...imageBlocks(message)] : message.content,
        ...(message.toolOk === false ? { is_error: true } : {}),
      }],
    };
  }

  const content: ContentBlock[] = message.content
    ? [{ type: 'text', text: message.content }]
    : [];
  if (message.role === 'user') {
    content.push(...imageBlocks(message));
  }
  if (message.role === 'assistant' && message.reasoningEnvelope?.field === 'anthropic_thinking') {
    content.unshift(...message.reasoningEnvelope.value.filter(isContentBlock));
  }
  for (const toolCall of message.toolCalls ?? []) {
    content.push({
      type: 'tool_use',
      id: toolCall.id,
      name: forwardMap.get(toolCall.name) ?? toolCall.name,
      input: parseToolInput(toolCall.name, toolCall.arguments),
    });
  }
  return { role: message.role === 'assistant' ? 'assistant' : 'user', content };
}

function imageBlocks(message: ContextMessage): ContentBlock[] {
  return (message.images ?? []).flatMap(image => [{ type: 'text', text: imageIdentity(image) }, { type: 'image', source: {
    type: 'base64', media_type: image.mimeType,
    data: image.dataUrl.slice(image.dataUrl.indexOf(',') + 1),
  } }] );
}

function parseToolInput(name: string, value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch (error) {
    throw new Error(`Anthropic 工具历史参数无法解析：${name}`, { cause: error });
  }
  throw new Error(`Anthropic 工具历史参数必须是 JSON 对象：${name}`);
}

export function parseAnthropicResponse(
  source: Record<string, any>,
  nameMap: Map<string, string>,
): AnthropicResult {
  const blocks = Array.isArray(source.content) ? source.content : [];
  const text = blocks.filter(block => block?.type === 'text')
    .map(block => block.text ?? '').join('');
  const reasoning = blocks.filter(block => block?.type === 'thinking')
    .map(block => block.thinking ?? '').join('');
  const thinkingBlocks = blocks.filter(block =>
    block?.type === 'thinking' || block?.type === 'redacted_thinking');
  const toolCalls = blocks.filter(block => block?.type === 'tool_use' && block.name)
    .map(block => ({
      id: String(block.id ?? ''),
      name: nameMap.get(block.name) ?? block.name,
      arguments: JSON.stringify(block.input ?? {}),
    }));
  const reasoningEnvelope = thinkingEnvelope(thinkingBlocks);
  return {
    content: text,
    reasoningContent: reasoning || undefined,
    ...(reasoningEnvelope ? { reasoningEnvelope } : {}),
    finishReason: normalizeStopReason(source.stop_reason),
    ...parseAnthropicUsage(source.usage),
    toolCalls: toolCalls.length ? toolCalls : undefined,
  };
}

export function createAnthropicStreamAccumulator(
  nameMap: Map<string, string>,
  onChunk: (chunk: string) => void,
  onReasoning?: (chunk: string) => void,
) {
  const state: StreamState = {
    content: '', reasoning: '', finishReason: null, usage: {},
    tools: new Map(), thinkingBlocks: new Map(),
  };

  return {
    push(event: Record<string, any>) {
      applyStreamEvent(state, event, onChunk, onReasoning);
    },
    finish(): AnthropicResult {
      const toolCalls = [...state.tools.entries()].sort((a, b) => a[0] - b[0]).map(([, tool]) => ({
        id: tool.id,
        name: nameMap.get(tool.name) ?? tool.name,
        arguments: tool.json || '{}',
      }));
      const reasoningEnvelope = thinkingEnvelope(
        [...state.thinkingBlocks.entries()].sort((a, b) => a[0] - b[0]).map(([, block]) => block),
      );
      return {
        content: state.content,
        reasoningContent: state.reasoning || undefined,
        ...(reasoningEnvelope ? { reasoningEnvelope } : {}),
        finishReason: state.finishReason,
        ...parseAnthropicUsage(state.usage),
        toolCalls: toolCalls.length ? toolCalls : undefined,
      };
    },
  };
}

interface StreamState {
  content: string;
  reasoning: string;
  finishReason: AnthropicResult['finishReason'];
  usage: Record<string, unknown>;
  tools: Map<number, { id: string; name: string; json: string }>;
  thinkingBlocks: Map<number, ContentBlock>;
}

function applyStreamEvent(
  state: StreamState,
  event: Record<string, any>,
  onChunk: (chunk: string) => void,
  onReasoning?: (chunk: string) => void,
) {
  if (event.type === 'message_start') {
    Object.assign(state.usage, event.message?.usage);
  }
  if (event.type === 'content_block_start' && event.content_block?.type === 'tool_use') {
    state.tools.set(event.index ?? 0, {
      id: event.content_block.id ?? '', name: event.content_block.name ?? '',
      json: event.content_block.input && Object.keys(event.content_block.input).length
        ? JSON.stringify(event.content_block.input) : '',
    });
  }
  if (event.type === 'content_block_start'
    && ['thinking', 'redacted_thinking'].includes(event.content_block?.type)) {
    state.thinkingBlocks.set(event.index ?? 0, { ...event.content_block });
  }
  const delta = event.type === 'content_block_delta' ? event.delta ?? {} : {};
  if (delta.type === 'text_delta' && delta.text) {
    state.content += delta.text;
    onChunk(delta.text);
  }
  if (delta.type === 'thinking_delta' && delta.thinking) {
    state.reasoning += delta.thinking;
    appendThinkingField(state, event.index ?? 0, 'thinking', delta.thinking);
    onReasoning?.(delta.thinking);
  }
  if (delta.type === 'signature_delta' && delta.signature) {
    appendThinkingField(state, event.index ?? 0, 'signature', delta.signature);
  }
  if (delta.type === 'input_json_delta') {
    const tool = state.tools.get(event.index ?? 0);
    if (tool) tool.json += delta.partial_json ?? '';
  }
  if (event.type === 'message_delta') {
    Object.assign(state.usage, event.usage);
    state.finishReason = normalizeStopReason(event.delta?.stop_reason);
  }
}

function appendThinkingField(
  state: StreamState,
  index: number,
  field: 'thinking' | 'signature',
  chunk: string,
) {
  const block = state.thinkingBlocks.get(index) ?? { type: 'thinking' };
  block[field] = `${typeof block[field] === 'string' ? block[field] : ''}${chunk}`;
  state.thinkingBlocks.set(index, block);
}

function isContentBlock(value: unknown): value is ContentBlock {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function thinkingEnvelope(blocks: unknown[]): ProviderReasoningEnvelope | undefined {
  return blocks.length ? { field: 'anthropic_thinking', value: blocks } : undefined;
}

function normalizeStopReason(value: unknown): AnthropicResult['finishReason'] {
  if (value === 'model_context_window_exceeded') throw providerHttpError(422,
    JSON.stringify({ error: { code: 'context_window_exceeded', message: 'Model context window exceeded' } }));
  if (value === 'pause_turn') throw frameworkError({ code: 'MODEL_PROVIDER_CONTINUATION_UNSUPPORTED',
    kind: 'protocol', message: '模型要求续接服务器端工具执行，当前传输不支持此类续接',
    source: 'llm-bridge.anthropic', retryable: false });
  if (value === 'tool_use') return 'tool_calls';
  if (value === 'max_tokens') return 'length';
  if (value === 'end_turn' || value === 'stop_sequence' || value === 'refusal') return 'stop';
  return null;
}
