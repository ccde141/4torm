import { providerHost } from './host.js';
import type { ProviderAdapter, ProviderGenerationLimits, ProviderModelIdentity } from '../contracts/provider-adapter.js';
import { DEEPSEEK_CONFIG_LIMITS, normalizeDeepSeekRuntimeConfig } from '../config/deepseek-config.js';
import { mergeCustomRequestParameters } from './custom-request-parameters.js';

export const deepSeekAdapter: ProviderAdapter = {
  id: 'deepseek',
  matches: identity => providerHost(identity.baseUrl) === 'api.deepseek.com',
  capabilities: {
    temperature: 'passthrough',
    maxTokensField: 'max_tokens',
    reasoningHistory: 'reasoning_content',
  },
  generationLimits: deepSeekGenerationLimits,
  constrainOutputTokens: tokens => {
    if (!Number.isSafeInteger(tokens) || tokens < 1) {
      throw new Error('DeepSeek max_tokens 必须是正整数');
    }
    return Math.min(tokens, DEEPSEEK_CONFIG_LIMITS.maxOutputTokens.max);
  },
  disableThinking: body => {
    body.thinking = { type: 'disabled' };
    delete body.reasoning_effort;
    return true;
  },
  normalizeRequest: (body, identity) => {
    const defaults = normalizeDeepSeekRuntimeConfig({ generationDefaults: identity.generationDefaults })
      .generationDefaults;
    const mode = defaults.thinkingMode;
    const custom = identity.customRequestParameters;
    const disablesThinking = custom && typeof custom === 'object'
      && 'reasoning_effort' in custom && custom.reasoning_effort === 'none';
    const enableByDefault = mode === 'auto' && isV4Model(identity.model) && !disablesThinking;
    if (mode !== 'auto' || enableByDefault) {
      body.thinking = { type: mode === 'disabled' ? 'disabled' : 'enabled' };
    } else {
      delete body.thinking;
    }
    const thinking = mode === 'enabled' || enableByDefault
      || (mode === 'auto' && identity.model.toLowerCase() === 'deepseek-reasoner');
    if (thinking) {
      removeIgnoredSampling(body);
      if (defaults.reasoningEffort !== 'auto') body.reasoning_effort = defaults.reasoningEffort;
      else delete body.reasoning_effort;
      return;
    }
    if (defaults.temperature !== null) body.temperature = defaults.temperature;
    if (defaults.topP !== null) body.top_p = defaults.topP;
    delete body.reasoning_effort;
  },
};

function deepSeekGenerationLimits(identity: ProviderModelIdentity): ProviderGenerationLimits {
  const defaults = normalizeDeepSeekRuntimeConfig({ generationDefaults: identity.generationDefaults })
    .generationDefaults;
  const model = identity.model.toLowerCase();
  const knownV4 = isV4Model(model);
  const body: Record<string, unknown> = {};
  deepSeekAdapter.normalizeRequest?.(body, identity);
  const final = mergeCustomRequestParameters(body, identity.customRequestParameters);
  const thinking = final.thinking;
  const switchValue = thinking && typeof thinking === 'object' && !Array.isArray(thinking)
    ? (thinking as Record<string, unknown>).type : undefined;
  const effort = final.reasoning_effort;
  const reasoning = switchValue === 'disabled' ? false : switchValue === 'enabled' ? true
    : typeof effort === 'string' ? effort !== 'none'
      : defaults.thinkingMode !== 'auto' ? defaults.thinkingMode === 'enabled'
        : knownV4 || model === 'deepseek-reasoner' ? true
          : model === 'deepseek-chat' ? false : undefined;
  // https://api-docs.deepseek.com/api/create-chat-completion/ (V4 total output includes thinking).
  return {
    maxOutputTokens: DEEPSEEK_CONFIG_LIMITS.maxOutputTokens.max,
    ...(knownV4 ? { contextWindowTokens: 1_048_576 } : {}),
    ...(reasoning === undefined ? {} : { reasoning }),
  };
}

function isV4Model(model: string): boolean {
  const normalized = model.toLowerCase();
  return normalized.startsWith('deepseek-v4') || normalized === 'deepseek-flash';
}

function removeIgnoredSampling(body: Record<string, unknown>): void {
  delete body.temperature;
  delete body.top_p;
  delete body.presence_penalty;
  delete body.frequency_penalty;
}
