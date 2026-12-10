import { backendFetch } from '../../../lib/backend-client';
import { errorFromResponse } from '../../../api/error-contract';
import type { CoordinatorCalls } from './coordinator-model';

async function read<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await backendFetch(`/api/cyclone/coordinator/calls${path}`, { signal });
  if (!response.ok) throw await errorFromResponse(response, `HTTP ${response.status}`);
  return response.json();
}
export const readCoordinatorCalls = (page: number, signal: AbortSignal) => read<CoordinatorCalls>(`?page=${page}`, signal);
