import { frameworkError } from '../shared/framework-error.js';
import type {
  CollaborationContext,
  CollaborationFeature,
  FeatureOperationHandler,
  OperationIdentity,
} from './contracts.js';
import { inspectOperationFact } from './operation-output.js';
import type { ProbeItem } from '../../shared/probes/public.js';

export interface OperationWaitResult {
  fact: ProbeItem;
  timedOut: boolean;
}

export async function waitForOperation(
  operations: FeatureOperationHandler,
  feature: CollaborationFeature,
  identity: OperationIdentity,
  timeoutMs: number,
  context: CollaborationContext,
): Promise<OperationWaitResult> {
  const { signal } = context;
  if (!operations.subscribe) throw waitError(
    'FEATURE_OPERATION_WAIT_UNAVAILABLE', '该功能区没有提供运行变化通知', feature, identity,
  );
  if (signal?.aborted) throw abortReason(signal);
  let wake!: () => void;
  const changed = new Promise<'changed'>(resolve => { wake = () => resolve('changed'); });
  let interrupt!: (state: 'aborted' | 'timeout') => void;
  const interrupted = new Promise<'aborted' | 'timeout'>(resolve => { interrupt = resolve; });
  const observer = new AbortController();
  const timeoutError = frameworkError({ code: 'FEATURE_OPERATION_WAIT_TIMEOUT', kind: 'timeout',
    message: '等待超时，尚未确认该次运行状态', source: 'collaboration.router',
    retryable: true, details: { feature, ...identity } });
  const abort = () => {
    interrupt('aborted');
    observer.abort(signal?.reason);
  };
  const timer = setTimeout(() => {
    interrupt('timeout');
    observer.abort(timeoutError);
  }, timeoutMs);
  signal?.addEventListener('abort', abort, { once: true });
  let unsubscribe: (() => void) | undefined;
  try {
    unsubscribe = operations.subscribe(identity, wake);
    const inspect = () => requireFact(operations, feature, identity, observer.signal, context);
    const initial = await untilInterrupted(inspect());
    if (initial === 'timeout') throw timeoutError;
    if (!isActive(initial)) return { fact: initial, timedOut: false };
    const event = await untilInterrupted(changed);
    const latest = event === 'timeout' ? event : await untilInterrupted(inspect());
    // The deadline can expire before a second verified read is available.
    return latest === 'timeout' ? { fact: initial, timedOut: true } : { fact: latest, timedOut: false };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    unsubscribe?.();
  }

  async function untilInterrupted<T>(work: Promise<T>): Promise<T | 'timeout'> {
    const result = await Promise.race([interrupted, work]);
    if (result === 'aborted' || signal?.aborted) throw abortReason(signal);
    return result;
  }
}

async function requireFact(
  operations: FeatureOperationHandler,
  feature: CollaborationFeature,
  identity: OperationIdentity,
  signal: AbortSignal,
  context: CollaborationContext,
): Promise<ProbeItem> {
  const fact = await inspectOperationFact(operations, feature, 'waitOperation', identity, signal, context);
  if (!fact) throw waitError(
    'FEATURE_OPERATION_NOT_FOUND', '运行句柄不存在或已被更新', feature, identity,
  );
  return fact;
}

function isActive(fact: ProbeItem): boolean {
  return fact.status === 'queued' || fact.status === 'running';
}

function abortReason(signal?: AbortSignal): Error {
  return signal?.reason instanceof Error ? signal.reason : new Error('运行等待已中止');
}

function waitError(
  code: string,
  message: string,
  feature: CollaborationFeature,
  identity: OperationIdentity,
) {
  return frameworkError({ code, kind: 'not_found', message, source: 'collaboration.router',
    retryable: false, details: { feature, ...identity } });
}
