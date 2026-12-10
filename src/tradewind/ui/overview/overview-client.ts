import { errorFromResponse } from '../../../api/error-contract';
import { backendFetch, createBackendEventSource } from '../../../lib/backend-client';
import type { WorkflowRunSummary } from '../workspace/records/records-client';

const workspace = '/api/tradewind';
const calls = `${workspace}/coordinator/calls`;

export interface CoordinatorFallback {
  configuredModel: string;
  callerModelKey: string;
}
export type CoordinatorState = 'queued' | 'running' | 'waiting' | 'question' | 'delivery' | 'failed' | 'paused' | 'completed';
export interface CoordinatorCall {
  id: string;
  objective: string;
  sourceTitle?: string;
  sourceSessionId?: string;
  state: CoordinatorState;
  updatedAt: string;
  reportSummary?: string;
  fallback?: CoordinatorFallback;
  fallbackMessage?: string;
}
export interface CoordinatorCallPage {
  items: CoordinatorCall[];
  nextCursor?: string;
  activeCallId?: string;
  counts: { running: number; pending: number; delivered: number };
  fallback?: CoordinatorFallback;
  fallbackMessage?: string;
}

export interface CoordinatorTraceEvent {
  type: 'reasoning' | 'tool' | 'notice' | 'report' | 'status';
  text: string;
  at?: string;
  tool?: string;
}
export interface CoordinatorDetail { call: CoordinatorCall; events: CoordinatorTraceEvent[] }

export interface OverviewRun extends WorkflowRunSummary {
  workflowName?: string;
  mode?: 'manual' | 'auto';
  outputSummary?: string;
  canResume?: boolean;
}

async function read<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await backendFetch(path, { signal });
  if (!response.ok) throw await errorFromResponse(response);
  return response.json();
}

export function readCoordinatorCalls(signal: AbortSignal, cursor?: string): Promise<CoordinatorCallPage> {
  const query = new URLSearchParams({ limit: '3' });
  if (cursor) query.set('cursor', cursor);
  return read(`${calls}?${query}`, signal);
}

export const readCoordinatorDetail = (id: string, signal: AbortSignal): Promise<CoordinatorDetail> =>
  read(`${calls}/${encodeURIComponent(id)}`, signal);

export const subscribeCoordinatorTrace = (id: string) =>
  createBackendEventSource(`${calls}/${encodeURIComponent(id)}/events`);

export const readOverviewRuns = (signal: AbortSignal): Promise<{ items: OverviewRun[] }> =>
  read(`${workspace}/overview/runs?limit=12`, signal);
