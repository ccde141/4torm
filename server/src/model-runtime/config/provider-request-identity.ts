import type { ProviderModelIdentity } from '../contracts/provider-adapter.js';
import type { HistoryPolicy } from '../contracts/reasoning-state.js';
import { resolveProviderSelection } from './provider-selection.js';
import type { ToolTransportProvider } from './tool-transport-contract.js';

export interface ProviderRequestConfig extends ToolTransportProvider {
  modelReasoningHistory?: Record<string, HistoryPolicy>;
}

export function createProviderRequestIdentity(
  provider: ProviderRequestConfig,
  model: string,
  selection = resolveProviderSelection(provider, model),
): ProviderModelIdentity {
  return {
    baseUrl: provider.baseUrl,
    model,
    reasoningHistory: provider.modelReasoningHistory?.[model],
    profile: provider.modelProfiles?.[model],
    // Legacy providers still resolve their adapter by profile and endpoint.
    ...(selection.source === 'explicit' ? { providerType: selection.providerType } : {}),
    runtimePolicy: provider.runtimePolicy,
    generationDefaults: provider.generationDefaults,
    customRequestParameters: provider.customRequestParameters,
  };
}
