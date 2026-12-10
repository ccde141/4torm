import { backendFetch } from '../lib/backend-client';

const route = '/api/settings/delegation';

export type CoordinatorAvailability = 'unconfigured' | 'unknown' | 'online' | 'offline';

export interface FeatureCoordinatorSettings {
  feature: string;
  title: string;
  modelKey: string | null;
  availability: CoordinatorAvailability;
}

async function readResponse<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { error?: string };
    throw new Error(body.error || `HTTP ${response.status}`);
  }
  return response.json() as Promise<T>;
}

export async function readFeatureCoordinatorSettings(signal: AbortSignal): Promise<FeatureCoordinatorSettings[]> {
  return readResponse(await backendFetch(route, { signal }));
}

export async function setFeatureCoordinatorModel(feature: string, modelKey: string | null): Promise<FeatureCoordinatorSettings> {
  return readResponse(await backendFetch(`${route}/${encodeURIComponent(feature)}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ modelKey }),
  }));
}
