import type { ProviderModelCapabilities } from './provider-adapter.js';

export type ProviderProtocol = 'openai-chat-completions' | 'anthropic-messages';

export interface EffectiveToolFormat {
  toolFormat: 'native' | 'text';
  toolEvidence: 'native-confirmed' | 'text-required' | 'unverified';
}

export interface EffectiveModelRuntime extends EffectiveToolFormat {
  protocol: ProviderProtocol;
  reasoningHistory: ProviderModelCapabilities['reasoningHistory'] | 'anthropic_thinking' | 'invalid';
  configuredTransport?: string;
}
