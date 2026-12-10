import { providerHost } from './host.js';
import type { ProviderAdapter } from '../contracts/provider-adapter.js';
import { normalizeDashScopeConfig } from '../config/dashscope-config.js';

// These Model Studio models support thinking but default it off.
const DEFAULT_ENABLE_THINKING_MODELS = new Set([
  'qwen-plus', 'qwen-plus-latest', 'qwen-plus-2025-04-28',
  'qwen-flash', 'qwen-flash-2025-07-28',
  'kimi-k2.5', 'kimi-k2.6',
]);

// Model Studio Chat Completions only accepts preserve_thinking on documented models.
const THINKING_REPLAY_MODELS = new Set([
  'qwen4-max',
  'qwen3.8-max', 'qwen3.8-max-0902', 'qwen3.8-flash', 'qwen3.8-omni-flash',
  'qwen3.7-max', 'qwen3.7-plus', 'qwen3.7-plus-2026-05-26', 'qwen3.7-flash', 'qwen3.7-flash-2026-07-15',
  'qwen3.6-plus', 'qwen3.6-plus-2026-04-02', 'qwen3.6-flash', 'qwen3.6-flash-2026-04-16',
  'kimi-k2.6', 'kimi-k2.7-code', 'kimi/kimi-k2.7-code', 'kimi/kimi-k2.7-code-highspeed',
  'kimi/kimi-k3.1-pro', 'kimi/kimi-k3.1-pro-highspeed',
]);
const GLM_CLEAR_THINKING_MODELS = new Set(['glm-5.3', 'glm-5.2', 'glm-5.1', 'glm-5']);

export const dashScopeAdapter: ProviderAdapter = {
  id: 'dashscope',
  matches: identity => (
    isDashScopeHost(providerHost(identity.baseUrl))
    && isReasoningModel(identity.model)
  ),
  capabilities: {
    temperature: 'passthrough',
    maxTokensField: 'max_tokens',
    reasoningHistory: 'reasoning_content',
  },
  normalizeRequest: (body, identity) => {
    const defaults = normalizeDashScopeConfig({ generationDefaults: identity.generationDefaults })
      .generationDefaults;
    delete body.enable_thinking;
    delete body.preserve_thinking;
    delete body.thinking_budget;
    normalizeThinking(body, identity.model, defaults.thinkingMode, defaults.thinkingBudgetTokens);
    if (identity.reasoningHistory !== 'omit' && defaults.thinkingMode !== 'disabled' && hasAssistantThinking(body.messages)) {
      if (supportsThinkingReplay(identity.model)) body.preserve_thinking = true;
      if (GLM_CLEAR_THINKING_MODELS.has(identity.model.toLowerCase())) body.clear_thinking = false;
    }
    if (defaults.temperature !== null) body.temperature = defaults.temperature;
    if (defaults.topP !== null) body.top_p = defaults.topP;
  },
};

function normalizeThinking(
  body: Record<string, unknown>, model: string,
  mode: 'auto' | 'enabled' | 'disabled', budget: number | null,
): void {
  if (mode !== 'auto' && !isReasoningModel(model)) {
    throw new Error(`百炼模型 ${model} 未验证显式思考模式`);
  }
  if (mode !== 'auto') {
    body.enable_thinking = mode === 'enabled';
  } else if (DEFAULT_ENABLE_THINKING_MODELS.has(model.toLowerCase())) {
    // Thinking is incompatible with required and named tool choices.
    const choice = body.tool_choice;
    if (choice === undefined || choice === 'auto' || choice === 'none') body.enable_thinking = true;
  }
  if (budget === null) return;
  if (!isReasoningModel(model)) throw new Error('百炼 thinkingBudgetTokens 仅适用于已验证的思考模型');
  if (mode === 'disabled') throw new Error('百炼关闭思考时不能设置 thinkingBudgetTokens');
  body.thinking_budget = budget;
}

function isDashScopeHost(host: string): boolean {
  return host === 'dashscope.aliyuncs.com' || host === 'dashscope-intl.aliyuncs.com';
}

function isReasoningModel(model: string): boolean {
  const normalized = model.toLowerCase();
  return normalized === 'qwen4-max' || normalized.startsWith('qwen3') || normalized.startsWith('qwq')
    || DEFAULT_ENABLE_THINKING_MODELS.has(normalized);
}

function supportsThinkingReplay(model: string): boolean {
  const normalized = model.toLowerCase();
  const snapshot = /^qwen3\.7-max-(\d{4}-\d{2}-\d{2})$/.exec(normalized)?.[1];
  return THINKING_REPLAY_MODELS.has(normalized) || (snapshot !== undefined && snapshot >= '2026-05-20');
}

function hasAssistantThinking(messages: unknown): boolean {
  return Array.isArray(messages) && messages.some(message => message?.role === 'assistant'
    && typeof message.reasoning_content === 'string' && message.reasoning_content.length > 0);
}
