/**
 * LLM 桥接 —— Node 端调用 OpenAI 兼容接口
 *
 * 共享基础设施：信风 & 对流共用。
 * 复用 4torm 约定：data/providers.json + Agent.model "pvd_xxx:model-name" 格式。
 *
 * 与 4torm 的差异：
 * - 不走浏览器 fetch；用 Node 18+ 自带的全局 fetch
 * - 提供商请求仅从后端发出，前端通过固定模型运行接口进行配置和检测
 */

import fs from 'node:fs/promises';
import { modelRetryAfter, withModelRequestRetry } from './model-request-retry.js';
import { resolveModelResponseWait, withModelResponseWait } from '../../model-runtime/scheduling/model-response-wait.js';
import { inferenceDispatcher } from '../../model-runtime/providers/inference-transport.js';
import { logModelDiagnostic } from '../../config/developer-mode.js';
import { createRuntimeFetch, providerRequestHeaders } from '../../model-runtime/providers/runtime-fetch.js';
import path from 'node:path';
import type {
  ContextMessage,
  LLMOptions,
  NativeToolCall,
  ProviderReasoningEnvelope,
} from './types';
import type { ToolDef } from './tool-defs-loader';
import { toProviderToolsWithMap, parseToolCalls, restoreToolName, makeToolCallAccumulator } from './tool-bridge';
import { providersFile } from '../../services/data-paths.js';
import { createToolProgressTracker, type ToolPreparationProgress } from './tool-progress.js';
import {
  discoverProviderRuntimeCapabilities,
  normalizeChatRequestBody,
  resolveMaxOutputTokens,
  resolveRequestTemperature,
  resolveSafePromptTokens,
} from './provider-normalization.js';
import {
  extractReasoningText,
  extractReasoningEnvelope,
} from './provider-messages.js';
import { compileModelMessages } from './model-request/compile.js';
import { projectRequestImages, type PublishedRequestHistory } from './model-request/published-history.js';
import { readImageInputEvidence } from '../../shared/model-image-input.js';
import type { ModelImageInput } from './model-request/image-input.js';
import {
  buildAnthropicRequest,
  parseAnthropicResponse,
} from './provider-transports/anthropic.js';
import { parseAnthropicSSEStream } from './provider-transports/anthropic-stream.js';
import type { ProviderProtocol } from './provider-transports/protocol.js';
import { parseTextToolResponse } from './text-tool-protocol.js';
import { TextToolStreamGate } from './text-tool-stream-gate.js';
import { assertProviderStreamComplete } from './provider-stream-completion.js';
import { resolveProviderSelection } from '../../model-runtime/config/provider-selection.js';
import { resolveProviderAdapter } from '../../model-runtime/providers/registry.js';
import { resolveLoggedProviderSelection } from '../../model-runtime/config/provider-selection-log.js';
import { providerScheduler } from '../../model-runtime/scheduling/provider-scheduler.js';
import { providerHttpError, providerImageCountLimit, providerNetworkError, providerResponseError,
  providerTransportError } from './provider-request-error.js';
import { resolveEffectiveToolFormat, resolveToolTransportContract } from '../../model-runtime/config/tool-transport-contract.js';
import { createProviderRequestIdentity } from '../../model-runtime/config/provider-request-identity.js';
import { resolveProviderGenerationBudget, type ProviderGenerationBudgetRequest }
  from '../../model-runtime/providers/generation-budget.js';
import { enforceProviderOutputBudget } from './provider-output-budget.js';
import { applyProviderOutputControl, type ProviderOutputControl } from './provider-output-control.js';
import { createModelRequestUsage, estimateRequestInput, type CurrentInputEstimate,
  type ModelRequestPurpose } from './model-request-usage.js';
import { frameworkError, FrameworkError } from './framework-error.js';
import { modelHistoryRevision } from '../../model-runtime/config/provider-revisions.js';
import type { StoredProvider } from '../../model-runtime/config/provider-store.js';
import { selectHistoryState, type HistoryPolicy } from '../../model-runtime/providers/reasoning-history.js';
import type { ModelHistoryState, ReasoningTextField } from '../../model-runtime/contracts/reasoning-state.js';

interface Provider {
  modelHistoryRevisions?: Record<string, string>;
  modelReasoningHistory?: Record<string, HistoryPolicy>;
  id: string;
  baseUrl: string;
  apiKey?: string;
  headers?: Record<string, string>;
  customHeaders?: Record<string, string>;
  protocol?: 'auto' | ProviderProtocol;
  providerType?: unknown;
  transport?: unknown;
  models?: string[];
  nativeMode?: 'auto' | 'native' | 'text';
  nativeProbe?: Record<string, { native: boolean; probedAt: string }>;
  modelCapabilities?: Record<string, {
    tools?: { status: 'supported' | 'unsupported'; checkedAt: string; method?: string };
    vision?: { status: 'accepted' | 'supported' | 'unsupported'; checkedAt: string; method?: string };
  }>;
  modelProfiles?: Record<string, string>;
  modelResponseWaitMinutes?: Record<string, number>;
  toolTransports?: Record<string, {
    status: 'native-confirmed' | 'text-required'; checkedAt: string; fingerprint: string;
  }>;
  runtimePolicy?: unknown;
  generationDefaults?: unknown;
  customRequestParameters?: unknown;
  customParameterDefinitions?: unknown;
}

interface ProvidersFile {
  providers?: Provider[];
}

interface ChatCompletionResponse {
  choices?: Array<{
    message?: {
      content?: string | null;
      tool_calls?: unknown[];
      reasoning_content?: string;
      reasoning?: string;
      thinking?: string;
      reasoning_details?: unknown[];
    };
    finish_reason?: string;
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  error?: { message?: string };
}

/** 单次 LLM 调用的 token 用量 */
export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

/** callLLM 的结构化返回值 */
export interface LLMResult {
  modelHistoryState?: ModelHistoryState;
  content: string;
  reasoningContent?: string;
  reasoningEnvelope?: ProviderReasoningEnvelope;
  /** 'stop' = 正常结束; 'length' = 输出被 max_tokens 截断; 'tool_calls' = 模型要调工具; null = 未知 */
  finishReason: 'stop' | 'length' | 'tool_calls' | null;
  /** API 返回的真实 token 用量（部分 provider 可能不返回，此时为 undefined） */
  usage?: TokenUsage;
  usageComplete?: boolean;
  /** 原生模式：解析出的工具调用（文本模式或无调用时为 undefined） */
  toolCalls?: NativeToolCall[];
}

/** 从 "pvd_xxx:model-name" 中提取 model id（去掉 provider 前缀） */
function extractModelId(fullKey: string): string {
  const parts = fullKey.split(':');
  return parts.length > 1 ? parts.slice(1).join(':') : fullKey;
}

/** 找 fullKey 对应的 provider */
function resolveProvider(providers: Provider[], fullKey: string): Provider | null {
  const providerId = fullKey.split(':')[0];
  return providers.find(p => p.id === providerId) ?? null;
}

async function loadProviders(dataDir: string): Promise<Provider[]> {
  const file = providersFile(dataDir);
  try {
    const raw = await fs.readFile(file, 'utf-8');
    const parsed = JSON.parse(raw) as ProvidersFile;
    return Array.isArray(parsed.providers) ? parsed.providers : [];
  } catch {
    return [];
  }
}

async function loadRequestProvider(dataDir: string, fullModelKey: string, model: string): Promise<Provider> {
  const provider = resolveProvider(await loadProviders(dataDir), fullModelKey);
  if (!provider) throw frameworkError({ code: 'MODEL_PROVIDER_NOT_FOUND', kind: 'not_found',
    message: `找不到模型 ${fullModelKey} 的提供商`, source: 'llm-bridge', retryable: false });
  // Historical providers without a catalog still allow their existing model bindings.
  if (provider.models !== undefined && (!Array.isArray(provider.models) || !provider.models.includes(model))) {
    throw frameworkError({ code: 'MODEL_NOT_REGISTERED', kind: 'not_found',
      message: `模型 ${provider.id}:${model} 已不在提供商配置中，请重新选择模型`, source: 'llm-bridge', retryable: false });
  }
  return provider;
}

/** 原生模式决议结果 */
export interface NativeModeDecision {
  /** 最终是否走原生工具调用 */
  native: boolean;
  /** 当前运行时仅按自动探测决议；保留字段供既有调用方读取。 */
  mode: 'auto' | 'native' | 'text';
  /** 旧版强制模式兼容字段，当前运行时恒为 false。 */
  forcedMismatch: boolean;
}

/**
 * 根据与当前端点、协议和模型匹配的工具传输探测结果选择循环。
 * 旧版 nativeMode/nativeProbe 配置保留可读，但不参与当前决议。
 * 未得到有效探测结论时先走原生，由文本工具调用回退处理兼容输出。
 */
export async function resolveNativeMode(dataDir: string, fullModelKey: string): Promise<NativeModeDecision> {
  const providers = await loadProviders(dataDir);
  const provider = resolveProvider(providers, fullModelKey);
  const model = extractModelId(fullModelKey);
  const { toolFormat } = resolveEffectiveToolFormat(provider, model);
  return { native: toolFormat === 'native', mode: 'auto', forcedMismatch: false };
}

type ProviderLLMResult = LLMResult & { reasoningField?: ReasoningTextField };

function applyTextToolFallback(
  result: ProviderLLMResult,
  tools: ToolDef[] | undefined,
  nameMap: Map<string, string>,
): ProviderLLMResult {
  if (!tools?.length || result.toolCalls?.length || result.finishReason === 'length') return result;
  const parsed = parseTextToolResponse(result.content);
  if (parsed.kind !== 'tool-call') return result;
  const name = restoreToolName(parsed.name, nameMap);
  if (!tools.some(tool => tool.name === name)) return result;
  return {
    ...result,
    content: '',
    finishReason: 'tool_calls',
    toolCalls: [{
      id: `text_fallback_${Date.now().toString(36)}`,
      name,
      arguments: JSON.stringify(parsed.arguments),
    }],
  };
}

export interface LLMCallParams {
  purpose?: ModelRequestPurpose;
  requestHistory?: PublishedRequestHistory;
  imageInput?: ModelImageInput;
  dataDir: string;
  fullModelKey: string;
  messages: ContextMessage[];
  options?: LLMOptions;
  /** Required framework allowance overrides provider defaults/custom output fields for this call only. */
  outputTokenBudget?: number;
  /** Optional limits for controlled generation; ordinary ReAct calls leave this unset. */
  outputControl?: ProviderOutputControl;
  /** 流式回调：每收到一个 token chunk 调一次。不传则走非流式。 */
  onChunk?: (chunk: string) => void;
  /** 原生思考流回调：模型吐 reasoning_content/reasoning/thinking 时调一次。
   *  与 onChunk 分开；模型未返回思考内容时不触发。 */
  onReasoning?: (chunk: string) => void;
  /** 原生工具参数生成进度；限频后回调，不包含参数正文。 */
  onToolProgress?: (progress: ToolPreparationProgress) => void;
  /** 中止信号：runner stop 时 abort，截断正在进行的 LLM 请求 */
  signal?: AbortSignal;
  /**
   * 原生工具调用：传入则激活原生模式（请求带 tools 参数、解析 tool_calls）。
   * 不传 = 纯文本模式（向后兼容，现有调用方行为不变）。
   */
  tools?: ToolDef[];
  /** Preserve historical tool encoding independently of tools offered for this request. */
  historyToolTransport?: 'native' | 'text';
}

export async function resolveModelPromptBudget(
  dataDir: string,
  fullModelKey: string,
): Promise<number | undefined> {
  const { identity, runtimeFetch } = await modelBudgetContext(dataDir, fullModelKey);
  const runtime = await discoverProviderRuntimeCapabilities(identity, runtimeFetch);
  const declared = resolveProviderAdapter(identity).generationLimits?.(identity)?.contextWindowTokens;
  const windows = [runtime?.contextWindowTokens, declared].filter((value): value is number => value !== undefined);
  if (!windows.length) return undefined;
  return resolveSafePromptTokens(Math.min(...windows), resolveMaxOutputTokens(identity));
}

/** Budget resolution and request translation share the same provider identity and runtime policy. */
export async function resolveModelGenerationBudget(
  dataDir: string, fullModelKey: string, requested: ProviderGenerationBudgetRequest,
) {
  const { identity, runtimeFetch } = await modelBudgetContext(dataDir, fullModelKey);
  return resolveProviderGenerationBudget(identity, requested, runtimeFetch);
}

async function modelBudgetContext(dataDir: string, fullModelKey: string) {
  const providers = await loadProviders(dataDir);
  const provider = resolveProvider(providers, fullModelKey);
  if (!provider) throw new Error(`找不到模型 ${fullModelKey} 的提供商`);
  const model = extractModelId(fullModelKey);
  const selection = resolveProviderSelection(provider, model);
  const identity = {
    baseUrl: provider.baseUrl,
    model,
    profile: provider.modelProfiles?.[model],
    // A legacy fallback is not an explicit choice: retain profile/host adapter matching.
    ...(selection.source === 'explicit' ? { providerType: selection.providerType } : {}),
    runtimePolicy: provider.runtimePolicy,
    generationDefaults: provider.generationDefaults,
    customRequestParameters: provider.customRequestParameters,
  };
  return { identity, runtimeFetch: createRuntimeFetch(provider) };
}

/** 构造请求公共部分 */
async function buildRequest(params: LLMCallParams, stream: boolean) {
  const { dataDir, fullModelKey, options } = params;
  if (!fullModelKey) throw new Error('Agent.model 为空，无法确定 LLM');

  const model = options?.model ?? extractModelId(fullModelKey);
  const provider = await loadRequestProvider(dataDir, fullModelKey, model);
  const modelHistoryState = selectHistoryState(params.messages, {
    providerId: provider.id, model, revision: modelHistoryRevision(provider as StoredProvider, model),
  });
  const vision = readImageInputEvidence(provider.modelCapabilities?.[model]?.vision);
  const selection = resolveLoggedProviderSelection(provider.id, provider, model);
  const { protocol } = resolveToolTransportContract(provider, model, selection);
  const input = params.imageInput;
  const imageOptions = { dataDir, vision, signal: params.signal, imageInput: input };
  const projection = params.requestHistory && await params.requestHistory.prepare(params.messages,
    JSON.stringify([dataDir, provider.id, model, modelHistoryState.revision, protocol, vision,
      params.tools ?? [], params.historyToolTransport, input?.imageIds, input?.limit, input?.requireAll]), imageOptions);
  const { messages, omission } = projection ?? await projectRequestImages(params.messages, imageOptions);
  if (protocol === 'anthropic-messages') {
    const request = buildAnthropicRequest({
      baseUrl: provider.baseUrl,
      apiKey: provider.apiKey,
      customHeaders: provider.customHeaders ?? provider.headers,
      customRequestParameters: provider.customRequestParameters,
      model,
      messages,
      modelHistoryState,
      tools: params.tools,
      historyToolTransport: params.historyToolTransport
        ?? (params.purpose === 'compaction' ? 'native' : undefined),
      stream,
      maxTokens: params.outputTokenBudget ?? options?.maxTokens ?? 8192,
      temperature: options?.temperature ?? 0.7,
      preferBody: params.outputControl?.preferBody,
    });
    enforceProviderOutputBudget(request.body, params.outputTokenBudget);
    if (params.purpose === 'compaction' && params.tools?.length) request.body.tool_choice = { type: 'none' };
    logCustomParameterFields(provider.id, provider.customRequestParameters);
    return {
      ...request,
      modelHistoryState,
      imageOmission: omission, publishHistory: projection?.commit,
      protocol,
      providerId: provider.id,
      concurrencyLimit: resolveProviderConcurrency(provider),
    };
  }

  const url = provider.baseUrl.replace(/\/+$/, '') + '/chat/completions';
  const headers = Object.fromEntries(providerRequestHeaders(provider, 'openai-chat-completions',
    { 'Content-Type': 'application/json' }));

  // 原生模式：先净化工具名，得到 nameMap（sanitized→original）供回填反解。
  // 同时反推 forward（original→sanitized），用于把历史 assistant.tool_calls 的名字
  // 也净化一致，否则多轮请求里旧的 mcp:... 名会再次触发 400。
  let nameMap = new Map<string, string>();
  let toolsParam: unknown[] | undefined;
  if (params.tools && params.tools.length > 0) {
    const r = toProviderToolsWithMap(params.tools, 'openai');
    toolsParam = r.tools;
    nameMap = r.nameMap;
  }
  const forwardMap = new Map<string, string>();
  for (const [sanitized, original] of nameMap) forwardMap.set(original, sanitized);
  for (const tool of params.tools ?? []) {
    if (!forwardMap.has(tool.name)) forwardMap.set(tool.name, tool.name);
  }

  const identity = {
    ...createProviderRequestIdentity(provider, model, selection),
    modelHistoryState,
  };
  const maxOutputTokens = resolveMaxOutputTokens(identity, params.outputTokenBudget ?? options?.maxTokens);
  const temperature = resolveRequestTemperature(identity, options?.temperature);
  const body: Record<string, unknown> = {
    model,
    messages: compileModelMessages(messages, {
      identity,
      forwardToolNames: forwardMap,
      toolTransport: params.historyToolTransport
        ?? (params.tools?.length || params.purpose === 'compaction' ? 'native' : 'text'),
    }),
    ...(temperature === undefined ? {} : { temperature }),
    // 通用默认 8192；显式 Provider 档案可声明更稳妥的默认值。
    // options.maxTokens 始终优先，长工具参数调用方仍可按任务提高预算。
    max_tokens: maxOutputTokens,
    stream,
  };
  if (toolsParam) {
    body.tools = toolsParam;
    body.tool_choice = 'auto';
  }
  // 流式时请求 provider 在最后一个 chunk 返回 usage
  if (stream) {
    body.stream_options = { include_usage: true };
  }
  const normalizedBody = normalizeChatRequestBody(
    identity,
    body,
  );
  enforceProviderOutputBudget(normalizedBody, params.outputTokenBudget, identity);
  if (params.purpose === 'compaction' && params.tools?.length) normalizedBody.tool_choice = 'none';
  applyProviderOutputControl(normalizedBody, identity, params.outputControl);
  logCustomParameterFields(provider.id, provider.customRequestParameters);
  return {
    url, headers, body: normalizedBody, nameMap, protocol, modelHistoryState,
    imageOmission: omission, publishHistory: projection?.commit,
    cumulativeStream: selection.providerType === 'minimax',
    providerId: provider.id,
    concurrencyLimit: resolveProviderConcurrency(provider),
  };
}

const DEFAULT_PROVIDER_CONCURRENCY = 3;

function resolveProviderConcurrency(provider: Provider): number {
  const policy = provider.runtimePolicy;
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) {
    return DEFAULT_PROVIDER_CONCURRENCY;
  }
  const configured = (policy as Record<string, unknown>).maxConcurrency;
  if (configured === undefined || configured === null) return DEFAULT_PROVIDER_CONCURRENCY;
  if (!Number.isInteger(configured) || (configured as number) < 1) {
    throw new Error(`Provider ${provider.id} 的 runtimePolicy.maxConcurrency 必须是正整数`);
  }
  return configured as number;
}

function logCustomParameterFields(providerId: string, parameters: unknown): void {
  if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) return;
  const fields = Object.keys(parameters);
  if (fields.length > 0) {
    logModelDiagnostic(`[provider-config] ${providerId} 发送自定义请求字段：${fields.join(', ')}`);
  }
}

/**
 * 只读预估当前输入，复用供应商请求编译，不发送请求或产生计费记录。
 * 模型配置不可用时给出带来源标记的规范上下文近似值。
 */
export async function estimateCurrentInput(params: LLMCallParams): Promise<CurrentInputEstimate> {
  let estimate: { tokens: number; images: number };
  let basis: CurrentInputEstimate['basis'] = 'compiled';
  try {
    // Request construction is local. It does not acquire a provider slot or emit usage.
    const request = await buildRequest(params, false);
    estimate = estimateRequestInput(request.body);
  } catch {
    // A removed provider must not make an existing conversation unreadable.
    // Keep binary images out of the textual fallback, and describe its narrower basis.
    basis = 'canonical';
    const messages = params.messages.map(message => ({ ...message,
      images: undefined, toolImages: undefined,
      content: message.images?.length || message.toolImages?.length
        ? [{ type: 'text', text: message.content },
          ...Array.from({ length: (message.images?.length ?? 0) + (message.toolImages?.length ?? 0) },
            () => ({ type: 'image_url', image_url: { url: '[image]' } }))]
        : message.content,
    }));
    estimate = estimateRequestInput({ messages, tools: params.tools });
  }
  return { ...estimate, model: params.fullModelKey, estimatedAt: new Date().toISOString(), basis };
}

/** Send one model request; provider slots and billing begin only on this path. */
export async function callLLM(params: LLMCallParams): Promise<LLMResult> {
  const useStream = typeof params.onChunk === 'function';
  let request = await buildRequest(params, useStream);
  let delivered = false;
  let narrowed = false;
  const guarded = { ...params,
    onChunk: (chunk: string) => { delivered ||= !!chunk; params.onChunk?.(chunk); },
    onReasoning: (chunk: string) => { delivered ||= !!chunk; params.onReasoning?.(chunk); },
    onToolProgress: (progress: ToolPreparationProgress) => { delivered = true; params.onToolProgress?.(progress); },
  };
  return withModelRequestRetry({ signal: params.signal, canRetry: () => !delivered,
    run: async () => {
      let admitted = false;
      const send = () => sendModelAttempt(guarded, request, useStream, () => {
        admitted = true;
        if (request.imageOmission) params.imageInput?.onOmission(request.imageOmission);
      });
      try { return await send(); }
      catch (error) {
        const input = params.imageInput;
        const limit = providerImageCountLimit(error);
        // An exact pre-admission limit permits one narrower request. Size and stream failures do not.
        if (!input || narrowed || admitted || delivered || params.signal?.aborted || limit === undefined
          || limit >= input.limit || limit >= estimateRequestInput(request.body).images) throw error;
        narrowed = true;
        input.limit = limit;
        request = await buildRequest(params, useStream);
        return send();
      }
    },
  });
}

async function sendModelAttempt(
  params: LLMCallParams, request: Awaited<ReturnType<typeof buildRequest>>, useStream: boolean,
  onAdmitted: () => void,
): Promise<LLMResult> {
  const meter = createModelRequestUsage(request.body, params.purpose);
  try {
    const result = await providerScheduler.run(request.providerId, request.concurrencyLimit,
      async () => {
        const { model, revision } = request.modelHistoryState;
        const provider = await loadRequestProvider(params.dataDir, params.fullModelKey, model);
        params.signal?.throwIfAborted();
        if (modelHistoryRevision(provider as StoredProvider, model) !== revision) {
          throw frameworkError({ code: 'MODEL_PROVIDER_CONFIGURATION_CHANGED', kind: 'conflict',
            message: '排队时模型提供商配置已变更，请重新发送', source: 'llm-bridge', retryable: false });
        }
        const responseWait = resolveModelResponseWait(provider.modelResponseWaitMinutes, model);
        return withModelResponseWait(params.signal, responseWait, (signal, touch) =>
          callLLMInner({ ...params, signal,
            onChunk: chunk => { if (chunk) touch(); params.onChunk?.(chunk); },
            onReasoning: chunk => { if (chunk) touch(); params.onReasoning?.(chunk); },
            onToolProgress: progress => { touch(); params.onToolProgress?.(progress); } },
          request, useStream, meter.report, () => meter.update({ state: 'sent', wasSent: true }), onAdmitted));
      }, params.signal);
    if (params.purpose === 'compaction' && (result.toolCalls?.length || result.finishReason === 'tool_calls'
      || parseTextToolResponse(result.content).kind === 'tool-call')) {
      meter.finish('failed', result.usage, false);
      throw frameworkError({ code: 'COMPACTION_TOOL_CALL_REJECTED', kind: 'provider',
        message: '压缩请求返回了工具调用，未执行，原会话保留', source: 'llm-bridge', retryable: false });
    }
    meter.finish('completed', result.usage, result.usageComplete ?? Boolean(result.usage));
    request.publishHistory?.();
    const { reasoningField, ...reply } = result;
    return { ...reply, modelHistoryState: {
      ...request.modelHistoryState,
      ...(reasoningField ? { reasoningField } : {}),
    } };
  } catch (error) {
    meter.finish(params.signal?.aborted ? 'cancelled' : 'failed');
    throw providerTransportError(error);
  }
}

async function callLLMInner(
  params: LLMCallParams,
  request: Awaited<ReturnType<typeof buildRequest>>,
  useStream: boolean,
  onUsage: (usage: TokenUsage) => void,
  onSent: () => void,
  onAdmitted: () => void,
): Promise<ProviderLLMResult> {
  const { url, headers, body, nameMap, protocol, cumulativeStream = false } = request;
  const bodyStr = JSON.stringify(body);

  // 诊断埋点：每次请求打 prompt 规模，看上下文是否随轮次膨胀（框架侧信号）。
  if (process.env.LLM_STREAM_DIAG === '1') {
    const msgCount = Array.isArray(body.messages) ? body.messages.length : 0;
    const maxTokens = body.max_completion_tokens ?? body.max_tokens;
    console.log(`[llm-request] 发送 prompt：消息数=${msgCount} body=${(bodyStr.length / 1024).toFixed(1)}KB max_tokens=${maxTokens}${body.tools ? ' +tools' : ''}`);
  }

  if (params.signal?.aborted) throw new Error('LLM 请求已被中止');

  let res: Response;
  try {
    onSent();
    const init: RequestInit & { dispatcher: typeof inferenceDispatcher } = {
      method: 'POST',
      headers,
      body: bodyStr,
      signal: params.signal,
      dispatcher: inferenceDispatcher,
    };
    res = await fetch(url, init);
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error;
    throw providerNetworkError(error);
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const failure = providerHttpError(res.status, text);
    const retryAfterMs = modelRetryAfter(res.headers.get('retry-after'));
    if (retryAfterMs !== undefined) failure.data.details = { ...failure.data.details, retryAfterMs };
    throw failure;
  }
  onAdmitted();

    // 成功响应
    if (!useStream) {
      if (protocol === 'anthropic-messages') {
        const data = await res.json() as Record<string, any>;
        const responseError = providerResponseError(data);
        if (responseError) throw responseError;
        const result = parseAnthropicResponse(data, nameMap);
        return applyTextToolFallback(result, params.tools, nameMap);
      }
      const data = (await res.json()) as ChatCompletionResponse;
      const responseError = providerResponseError(data);
      if (responseError) throw responseError;
      const message = data.choices?.[0]?.message;
      const rawContent = message?.content;
      // 原生模式：有 tool_calls 时 content 常为 null/空，属正常
      const toolCalls = params.tools || params.purpose === 'compaction' ? parseToolCalls(message, 'openai') : [];
      // 工具名反解（把净化名还原成原始 mcp:... ，react-loop 才能正确分发）
      for (const tc of toolCalls) tc.name = restoreToolName(tc.name, nameMap);
      const content = typeof rawContent === 'string' ? rawContent : '';
      const reasoning = extractReasoningText(message);
      const reasoningEnvelope = extractReasoningEnvelope(message);
      const rawReason = data.choices?.[0]?.finish_reason;
      const finishReason = normalizeFinishReason(rawReason);
      if (!content && toolCalls.length === 0 && !params.tools?.length
        && !(params.outputControl?.allowEmptyAtLimit && finishReason === 'length')) {
        throw new Error('LLM 返回结构异常：缺少 choices[0].message.content');
      }
      const usage = parseUsage(data.usage);
      return applyTextToolFallback({
        content,
        reasoningContent: reasoning?.value,
        reasoningField: reasoning?.field,
        reasoningEnvelope,
        finishReason,
        usage,
        usageComplete: completeUsageReport(data.usage),
        toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      }, params.tools, nameMap);
    }

    // 流式：疑似文本工具信封先缓冲，确认是普通正文后再显示。
    const gate = params.tools ? new TextToolStreamGate(params.onChunk!) : undefined;
    const onChunk = gate ? (chunk: string) => gate.push(chunk) : params.onChunk!;
    if (protocol === 'anthropic-messages') {
      const result = await parseAnthropicSSEStream(res, nameMap, onChunk, params.onReasoning, params.outputControl, onUsage, params.onToolProgress);
      const normalized = applyTextToolFallback(result, params.tools, nameMap);
      gate?.finish(Boolean(normalized.content));
      return normalized;
    }
    const result = await parseSSEStream(
      res, onChunk, !!params.tools || params.purpose === 'compaction', nameMap, params.onReasoning, params.onToolProgress,
      cumulativeStream, params.outputControl, onUsage,
    );
    const normalized = applyTextToolFallback(result, params.tools, nameMap);
    gate?.finish(Boolean(normalized.content));
    return normalized;
}

/** 标准化 finish_reason：不同 provider 可能返回不同值 */
function normalizeFinishReason(raw: string | undefined | null): 'stop' | 'length' | 'tool_calls' | null {
  if (!raw) return null;
  const lower = raw.toLowerCase();
  if (lower === 'stop' || lower === 'end_turn') return 'stop';
  if (lower === 'length' || lower === 'max_tokens') return 'length';
  if (lower === 'tool_calls' || lower === 'tool_use') return 'tool_calls';
  return null;
}

/** 解析 API 返回的 usage 对象 */
function parseUsage(raw: unknown): TokenUsage | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  const fields = ['prompt_tokens', 'completion_tokens', 'total_tokens'] as const;
  if (!fields.some(field => value[field] !== undefined)) return undefined;
  if (fields.some(field => value[field] !== undefined
    && (!Number.isSafeInteger(value[field]) || Number(value[field]) < 0))) return undefined;
  const prompt = Number(value.prompt_tokens ?? 0);
  const completion = Number(value.completion_tokens ?? 0);
  const total = Number(value.total_tokens ?? (prompt + completion));
  if (prompt === 0 && completion === 0 && total === 0) return undefined;
  return { promptTokens: prompt, completionTokens: completion, totalTokens: total };
}

function completeUsageReport(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const value = raw as Record<string, unknown>;
  return Number.isSafeInteger(value.prompt_tokens) && Number.isSafeInteger(value.completion_tokens);
}

/** 解析 OpenAI SSE 流，逐 chunk 回调，返回 LLMResult */
/** 从流式 tool_calls delta 里抽出可回显的片段（函数名首次出现 + arguments 增量）。 */
function extractToolArgDelta(deltas: unknown): string {
  if (!Array.isArray(deltas)) return '';
  let out = '';
  for (const d of deltas) {
    const fn = (d as any)?.function;
    if (!fn) continue;
    if (fn.name) out += `«${fn.name}» `;
    if (typeof fn.arguments === 'string') out += fn.arguments;
  }
  return out;
}

async function parseSSEStream(
  res: Response,
  onChunk: (chunk: string) => void,
  native: boolean,
  nameMap: Map<string, string>,
  onReasoning?: (chunk: string) => void,
  onToolProgress?: (progress: ToolPreparationProgress) => void,
  cumulativeStream = false,
  outputControl?: ProviderOutputControl,
  onUsage?: (usage: TokenUsage) => void,
): Promise<ProviderLLMResult> {
  const reader = res.body?.getReader();
  if (!reader) throw new Error('LLM 流式响应无 body');

  const decoder = new TextDecoder();
  let buffer = '';
  let full = '';
  let fullReasoning = '';
  let reasoningField: ReasoningTextField | undefined;
  let reasoningDetails: unknown[] = [];
  let finishReason: 'stop' | 'length' | 'tool_calls' | null = null;
  let explicitEnd = false;
  let usage: TokenUsage | undefined;
  let inputReported = false;
  let outputReported = false;
  const toolAcc = native ? makeToolCallAccumulator() : null;

  // 诊断只记录生成量和耗时，逐字回显需单独启用。
  const DIAG = process.env.LLM_STREAM_DIAG === '1';
  const ECHO = process.env.LLM_STREAM_ECHO === '1';
  const streamStart = Date.now();
  const progressTracker = createToolProgressTracker({
    startedAt: streamStart,
    onProgress: onToolProgress,
    restoreName: name => restoreToolName(name, nameMap),
  });
  let chunkCount = 0;
  let lastLogAt = 0;
  let toolArgLen = 0;        // 工具参数累积字符数（判断是否在流式增长）
  let toolArgLastLog = 0;
  // 静默心跳：LM Studio 攒整包发 tool 参数时 reader.read() 会长时间阻塞、零输出。
  // 每 10s 打一条心跳，区分「模型在后台生成(会持续心跳直到出结果)」与「彻底死了」。
  let lastActivityAt = Date.now();
  const heartbeat = DIAG ? setInterval(() => {
    const silent = ((Date.now() - lastActivityAt) / 1000).toFixed(0);
    if (Number(silent) >= 10) {
      console.log(`[llm-stream] ⏳ 已静默 ${silent}s（等待 provider 输出中，正文=${full.length} 工具参数=${toolArgLen}）`);
    }
  }, 10_000) : null;
  let echoMode = ''; // 'think' | 'text' | 'tool'，切换来源时换行标注前缀
  const echo = (kind: 'think' | 'text' | 'tool', s: string) => {
    if (!ECHO || !s) return;
    if (echoMode !== kind) {
      const label = kind === 'think' ? '🧠think' : kind === 'text' ? '✍️ text' : '🔧tool-args';
      process.stdout.write(`\n[agent:${label}] `);
      echoMode = kind;
    }
    process.stdout.write(s);
  };
  const logAccum = (tag: string) => {
    if (!DIAG) return;
    if (ECHO && echoMode) { process.stdout.write('\n'); echoMode = ''; }
    const secs = ((Date.now() - streamStart) / 1000).toFixed(1);
    const toolInfo = toolArgLen > 0 ? ` 工具参数=${toolArgLen}字符` : '';
    console.log(`[llm-stream] ${tag} 正文=${full.length}字符${toolInfo} chunks=${chunkCount} 耗时=${secs}s`);
  };

  // 单行处理抽成闭包：主循环与流结束后的残留 buffer 收尾复用同一套逻辑，
  // 避免末尾未换行的 chunk（部分聚合端最后一条 data 不补 \n\n 就关连接）被丢弃。
  const processLine = (line: string): boolean => {
      const trimmed = line.trim();
      if (!trimmed || !trimmed.startsWith('data:')) return false;
      const payload = trimmed.slice(5).trim();
      if (payload === '[DONE]') { explicitEnd = true; return true; }

      let parsed: unknown;
      try { parsed = JSON.parse(payload); } catch { return false; }
      const responseError = providerResponseError(parsed);
      if (responseError) throw responseError;
        const json = parsed as {
          choices?: Array<{
            delta?: {
              content?: string;
              tool_calls?: unknown[];
              reasoning_details?: unknown[];
            };
            finish_reason?: string | null;
            usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
          }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
        };
        const choice = json.choices?.[0];
        const reasoning = extractReasoningText(choice?.delta);
        if (reasoning) {
          reasoningField ??= reasoning.field;
          const chunk = cumulativeStream ? cumulativeSuffix(fullReasoning, reasoning.value) : reasoning.value;
          fullReasoning += chunk;
          echo('think', chunk);
          if (chunk && onReasoning) onReasoning(chunk);
        }
        if (Array.isArray(choice?.delta?.reasoning_details)) {
          reasoningDetails = cumulativeStream
            ? [...choice.delta.reasoning_details]
            : [...reasoningDetails, ...choice.delta.reasoning_details];
        }
        const rawToken = choice?.delta?.content;
        const token = rawToken && cumulativeStream ? cumulativeSuffix(full, rawToken) : rawToken;
        if (token) {
          full += token;
          chunkCount++;
          echo('text', token);
          onChunk(token);
          if (full.length - lastLogAt >= 2000) { lastLogAt = full.length; logAccum('生成中'); }
        }
        // 原生模式：累加 tool_calls 分片
        if (toolAcc && choice?.delta?.tool_calls) {
          const tcs = choice.delta.tool_calls as any[];
          progressTracker.push(tcs);
          const frag = extractToolArgDelta(tcs);
          toolArgLen += frag.length;
          echo('tool', frag);
          // 参数每累积 2000 字符打一次，确认是"在流"还是"卡住不动"
          if (DIAG && toolArgLen - toolArgLastLog >= 2000) {
            toolArgLastLog = toolArgLen;
            const secs = ((Date.now() - streamStart) / 1000).toFixed(1);
            console.log(`[tool-args] 参数累积=${toolArgLen}字符 耗时=${secs}s`);
          }
          toolAcc.push(tcs as any);
        }
        // finish_reason 出现在最后一个 chunk
        if (choice?.finish_reason) {
          finishReason = normalizeFinishReason(choice.finish_reason);
        }
        // usage 出现在 stream_options.include_usage 启用后的最后一个 chunk
        const rawUsage = parseUsage(json.usage) ? json.usage : choice?.usage;
        const reported = parseUsage(rawUsage);
        if (reported && rawUsage) {
          inputReported ||= rawUsage.prompt_tokens !== undefined;
          outputReported ||= rawUsage.completion_tokens !== undefined;
          const promptTokens = rawUsage.prompt_tokens ?? usage?.promptTokens ?? 0;
          const completionTokens = rawUsage.completion_tokens ?? usage?.completionTokens ?? 0;
          usage = { promptTokens, completionTokens,
            totalTokens: rawUsage.total_tokens ?? promptTokens + completionTokens };
          onUsage?.(usage);
        }
        // A delta may contain both thought and body: accept the complete delta before stopping.
        if (outputControl?.shouldStop?.()) {
          finishReason = 'length';
          return true;
        }
      return false;
  };

  try {
    let streamDone = false;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      lastActivityAt = Date.now();
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (processLine(line)) {
          streamDone = true;
          break;
        }
      }
      if (streamDone) {
        await reader.cancel();
        buffer = '';
        break;
      }
    }
  } catch (err) {
    if (heartbeat) clearInterval(heartbeat);
    // 详细错误仍交给调用方，公共日志只记录框架生成的分类。
    const code = err instanceof FrameworkError ? err.data.code : 'MODEL_STREAM_INTERRUPTED';
    logAccum('流中断');
    console.warn(`[llm-stream] ⚠ 流读取中断：${code}（已累积 ${full.length} 字符，finishReason=${finishReason ?? '未收到'}）`);
    throw err;
  }

  if (heartbeat) clearInterval(heartbeat);

  // 收尾：flush 解码器取出末尾残留的多字节字符（如中文），并入 buffer；
  // 再把最后一段未被换行终结的内容处理掉——否则末尾（常是思维链/正文结尾）会丢。
  buffer += decoder.decode();
  if (buffer) for (const line of buffer.split('\n')) processLine(line);

  assertProviderStreamComplete(explicitEnd || finishReason !== null);

  logAccum(`完成(finish=${finishReason ?? '无'})`);

  const toolCalls = toolAcc && toolAcc.hasAny() ? toolAcc.finish() : undefined;
  // 某些模型一次性返回工具参数，收尾时记录长度和截断信号。
  if (DIAG && toolCalls) {
    for (const tc of toolCalls) {
      const argLen = tc.arguments.length;
      const truncFlag = finishReason === 'length' ? ' ⚠被max_tokens截断(参数可能残缺)' : '';
      console.log(`[tool-final] «${tc.name}» 参数${argLen}字符${truncFlag}`);
    }
  }
  // 工具名反解（净化名 → 原始名），与非流式路径一致
  if (toolCalls) for (const tc of toolCalls) tc.name = restoreToolName(tc.name, nameMap);
  return {
    content: full,
    reasoningContent: fullReasoning || undefined,
    reasoningField,
    reasoningEnvelope: reasoningDetails.length > 0
      ? { field: 'reasoning_details', value: reasoningDetails }
      : undefined,
    finishReason,
    usage,
    usageComplete: inputReported && outputReported,
    toolCalls: toolCalls && toolCalls.length > 0 ? toolCalls : undefined,
  };
}

function cumulativeSuffix(previous: string, current: string): string {
  return current.startsWith(previous) ? current.slice(previous.length) : current;
}
