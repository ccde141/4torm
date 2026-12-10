/**
 * 信风原生 tool calls 适配器
 *
 * 职责：
 * - 包装 LLMCaller / ToolCaller 适配共享原生循环的类型约束
 * - 调用 runReActLoopNative（core 循环，不含业务挂起语义）
 * - 信风不需要 onToolError hook（无 ask / 无挂起）
 *
 * 信风文本协议适配保留在 tradewind-react-adapter.ts，native 路径独立。
 */

import type { ContextMessage } from '../../shared/types';
import { callLLM, type TokenUsage } from '../../shared/llm-bridge';
import type { ToolDef } from '../../shared/tool-defs-loader';
import {
  runReActLoopNative,
  type LLMCaller,
  type ToolCaller,
  type ReActLoopResult,
  type ReActStreamEvent,
} from '../../shared/react/native-loop';
import type { ToolCallRecord } from './tradewind-react-adapter';
import type { NodeRunnerEvent } from './node-runner';
import type { ReActTermination } from '../../shared/react/outcome.js';
import { captureTokenUsage } from './token-usage.js';
import { envelopeCompletionReminder } from './handoff-completion.js';

export interface NativeAdapterParams {
  dataDir: string;
  model: string;
  temperature: number;
  messages: ContextMessage[];
  toolDefs: ToolDef[];
  /** 工具执行器（由 NodeRunner 注入，已包含 delegate/contact 路由） */
  toolCaller: ToolCaller;
  onEvent?: (ev: NodeRunnerEvent) => void;
  /** Persist resolved provider usage before shared ReAct publishes its usage event. */
  onUsageResolved?: (usage: TokenUsage | null) => Promise<void>;
  llmTransform?: (llm: LLMCaller) => LLMCaller;
  signal?: AbortSignal;
  /** 正式信封轮需要执行交接工具才完成。 */
  completion?: { tool: string };
  retainFinalContext?: boolean;
}

/**
 * 信风原生 ReAct 适配器：包装参数注入共享原生循环。
 */
export async function runTradewindReActNative(
  params: NativeAdapterParams,
): Promise<{
  content: string; rawContent: string; toolCalls: ToolCallRecord[]; turns: number;
  usage?: TokenUsage; lastPromptTokens?: number; autoOutcome?: 'completed' | 'anomaly';
  termination: ReActTermination;
}> {
  const { dataDir, model, temperature, messages, toolDefs, toolCaller, onEvent, onUsageResolved, signal, completion } = params;

  const llm: LLMCaller = {
    async call(msgs, _opts, onChunk, sig, tools, onReasoning, onToolProgress) {
      return captureTokenUsage(
        () => callLLM({ dataDir, fullModelKey: model, messages: msgs, options: { temperature }, onChunk, signal: sig, tools, onReasoning, onToolProgress }),
        usage => onUsageResolved?.(usage) ?? Promise.resolve(),
      );
    },
  };

  // 事件翻译：共享循环的 ReActStreamEvent → 信风 NodeRunnerEvent
  const onLoopEvent = onEvent
    ? (ev: ReActStreamEvent) => {
        const translated = translateNativeLoopEvent(ev);
        if (translated) onEvent(translated);
      }
    : undefined;

  const result: ReActLoopResult = await runReActLoopNative({
    messages,
    llm: params.llmTransform?.(llm) ?? llm,
    tools: toolDefs.length > 0 ? toolCaller : undefined,
    toolDefs,
    onEvent: onLoopEvent,
    signal,
    completion: completion && { ...completion, reminder: envelopeCompletionReminder(completion.tool) },
    retainFinalContext: params.retainFinalContext,
    // 信风不注入 onToolError：无 ask、无挂起语义
  });

  return {
    content: result.content,
    rawContent: result.rawContent,
    toolCalls: result.toolCalls,
    turns: result.turns,
    usage: result.usage,
    lastPromptTokens: result.usage?.promptTokens,
    autoOutcome: result.autoOutcome,
    termination: result.termination,
  };
}

export function translateNativeLoopEvent(event: ReActStreamEvent): NodeRunnerEvent | undefined {
  if (event.type === 'model-request' && event.request) return { type: 'model-request', request: event.request };
  if (event.type === 'token') return { type: 'token', content: event.chunk ?? '' };
  if (event.type === 'reasoning') return { type: 'reasoning', content: event.chunk ?? '' };
  if (event.type === 'usage') return { type: 'usage', usage: event.usage ?? null };
  if (event.type === 'tool-progress' || event.type === 'heartbeat') return event;
  return undefined;
}
