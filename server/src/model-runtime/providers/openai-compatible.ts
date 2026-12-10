import type { ProviderAdapter } from '../contracts/provider-adapter.js';

export const openAICompatibleAdapter: ProviderAdapter = {
  id: 'openai-compatible',
  matches: () => true,
  capabilities: {
    temperature: 'passthrough',
    maxTokensField: 'max_tokens',
    reasoningHistory: 'observed',
  },
  normalizeRequest(body, identity) {
    if (identity.providerType === 'sglang' && /(?:^|\/)deepseek-v4\b/i.test(identity.model)) {
      // SGLang's V4 template uses `thinking`; custom request settings can override it.
      const template = body.chat_template_kwargs;
      body.chat_template_kwargs = {
        thinking: true,
        ...(template && typeof template === 'object' && !Array.isArray(template) ? template : {}),
      };
    }
  },
};
