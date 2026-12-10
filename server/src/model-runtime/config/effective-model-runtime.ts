import type { EffectiveModelRuntime } from '../contracts/effective-model-runtime.js';
import { isHistoryPolicy } from '../contracts/reasoning-state.js';
import { resolveProviderModelCapabilities } from '../providers/request-normalization.js';
import { createProviderRequestIdentity, type ProviderRequestConfig } from './provider-request-identity.js';
import { resolveProviderSelection, type ResolvedProviderSelection } from './provider-selection.js';
import { resolveEffectiveToolFormat, resolveToolTransportContract, type ToolTransportContract } from './tool-transport-contract.js';

export function readEffectiveModelRuntime(
  provider: ProviderRequestConfig,
  model: string,
): EffectiveModelRuntime | undefined {
  let selection: ResolvedProviderSelection;
  let contract: ToolTransportContract;
  let configuredTransport: string | undefined;
  try {
    selection = resolveProviderSelection(provider, model, diagnostic => {
      configuredTransport = diagnostic.configuredTransport;
    });
    contract = resolveToolTransportContract(provider, model, selection);
  } catch {
    // An unsupported legacy provider remains editable even when it cannot make requests.
    return undefined;
  }

  return {
    protocol: contract.protocol,
    ...resolveEffectiveToolFormat(provider, model, contract),
    reasoningHistory: resolveReasoningHistory(provider, model, selection, contract.protocol),
    ...(configuredTransport === undefined ? {} : { configuredTransport }),
  };
}

function resolveReasoningHistory(
  provider: ProviderRequestConfig,
  model: string,
  selection: ResolvedProviderSelection,
  protocol: ToolTransportContract['protocol'],
): EffectiveModelRuntime['reasoningHistory'] {
  if (protocol === 'anthropic-messages') return 'anthropic_thinking';
  const identity = createProviderRequestIdentity(provider, model, selection);
  if (identity.reasoningHistory !== undefined && !isHistoryPolicy(identity.reasoningHistory)) return 'invalid';
  return resolveProviderModelCapabilities(identity).reasoningHistory;
}
