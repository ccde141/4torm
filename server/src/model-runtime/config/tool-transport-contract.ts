import { resolveProviderSelection, type ProviderSelectionInput } from './provider-selection.js';
import { createHash } from 'node:crypto';
import type { TransportId } from '../contracts/provider-config.js';
import type { EffectiveToolFormat, ProviderProtocol } from '../contracts/effective-model-runtime.js';

const TOOL_TRANSPORT_PROBE_VERSION = 2;

export type { ProviderProtocol } from '../contracts/effective-model-runtime.js';

export interface ToolTransportProvider extends ProviderSelectionInput {
  id: string;
  baseUrl: string;
  protocol?: 'auto' | ProviderProtocol;
  generationDefaults?: unknown;
  customRequestParameters?: unknown;
  runtimePolicy?: unknown;
  toolTransports?: Record<string, { status: string; checkedAt: string; fingerprint: string }>;
}

export interface ToolTransportContract {
  protocol: ProviderProtocol;
  fingerprint: string;
}

function supportedProtocol(transport: TransportId): ProviderProtocol {
  if (transport === 'openai-chat-completions' || transport === 'anthropic-messages') return transport;
  throw new Error(`当前版本尚未实现模型传输协议：${transport}`);
}

export function resolveProviderProtocol(
  baseUrl: string,
  configured?: 'auto' | ProviderProtocol,
): ProviderProtocol {
  if (configured && configured !== 'auto') return configured;
  try {
    if (new URL(baseUrl).hostname.toLowerCase() === 'api.anthropic.com') return 'anthropic-messages';
  } catch {
    return 'openai-chat-completions';
  }
  return 'openai-chat-completions';
}

function normalizeBaseUrl(baseUrl: string): string {
  try {
    const url = new URL(baseUrl);
    return `${url.protocol}//${url.host.toLowerCase()}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    return baseUrl.trim().replace(/\/+$/, '');
  }
}

/** The probe and runtime use this same effective transport identity. */
export function resolveToolTransportContract(
  provider: ToolTransportProvider,
  model: string,
  selection = resolveProviderSelection(provider, model),
): ToolTransportContract {
  const protocol = selection.source === 'explicit'
    ? supportedProtocol(selection.transport)
    : resolveProviderProtocol(provider.baseUrl, provider.protocol);
  const profile = provider.modelProfiles?.[model] ?? 'auto';
  const fingerprint = JSON.stringify(selection.source === 'explicit'
    ? [provider.id, normalizeBaseUrl(provider.baseUrl), selection.transport,
      selection.providerType, model, profile, TOOL_TRANSPORT_PROBE_VERSION, ...settingsFingerprint(provider)]
    : [provider.id, normalizeBaseUrl(provider.baseUrl), protocol,
      model, profile, TOOL_TRANSPORT_PROBE_VERSION, ...settingsFingerprint(provider)]);
  return { protocol, fingerprint };
}

export function resolveEffectiveToolFormat(
  provider: ToolTransportProvider | null | undefined,
  model: string,
  contract?: ToolTransportContract,
): EffectiveToolFormat {
  const evidence = provider?.toolTransports?.[model];
  if (!provider || !evidence || evidence.fingerprint !== (contract ?? resolveToolTransportContract(provider, model)).fingerprint) {
    return { toolFormat: 'native', toolEvidence: 'unverified' };
  }
  if (evidence.status === 'text-required') return { toolFormat: 'text', toolEvidence: evidence.status };
  return { toolFormat: 'native', toolEvidence: evidence.status === 'native-confirmed' ? evidence.status : 'unverified' };
}

function settingsFingerprint(provider: ToolTransportProvider): string[] {
  const settings = [provider.generationDefaults, provider.customRequestParameters, provider.runtimePolicy];
  return settings.every(value => value === undefined) ? []
    : [createHash('sha256').update(JSON.stringify(settings)).digest('hex')];
}
