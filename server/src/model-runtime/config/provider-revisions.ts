import { createHash, randomUUID } from 'node:crypto';
import type { StoredProvider } from './provider-store.js';

/** Only human-editable request settings belong here; probe updates must not break history. */
const sharedFields = ['baseUrl', 'apiKey', 'headers', 'customHeaders', 'providerType', 'transport',
  'protocol', 'runtimePolicy', 'generationDefaults', 'customRequestParameters', 'nativeMode'] as const;
const modelFields = ['modelProfiles', 'modelReasoningHistory'] as const;

function stable(value: unknown): string {
  if (Array.isArray(value)) return JSON.stringify(value.map(item => JSON.parse(stable(item))));
  if (value && typeof value === 'object') return JSON.stringify(Object.fromEntries(
    Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, JSON.parse(stable(item))])));
  return JSON.stringify(value ?? null);
}

export function revisionSettings(provider: StoredProvider, model: string): string {
  return stable([
    ...sharedFields.map(key => provider[key]),
    ...modelFields.map(key => (provider[key] as Record<string, unknown> | undefined)?.[model]),
  ]);
}

/** Opaque version stored server-side. Unchanged saves and edits to other models retain it. */
export function updateProviderRevisions(previous: StoredProvider | undefined, next: StoredProvider): void {
  next.modelHistoryRevisions = Object.fromEntries((next.models ?? []).map(model => [model,
    previous && (previous.models ?? []).includes(model)
      && revisionSettings(previous, model) === revisionSettings(next, model)
      ? previous.modelHistoryRevisions?.[model] ?? 'legacy' : randomUUID(),
  ]));
}

export function modelHistoryRevision(provider: StoredProvider, model: string): string {
  // Include effective settings to detect external file edits as well. Never expose the digest input.
  return createHash('sha256').update(stable([
    provider.id, provider.modelHistoryRevisions?.[model] ?? 'legacy', revisionSettings(provider, model),
  ])).digest('hex');
}
