import { invokeFeature, observeAllFeature } from '../../../api/collaboration';
import { normalizeConvectionRound, type ConvectionLane } from './convection-round-state';

export interface ConvectionRoundIdentity {
  round: ConvectionLane;
  runId: string;
}

export type ConvectionTerminalStatus = 'completed' | 'partial' | 'paused' | 'aborted' | 'failed' | 'crashed';

export type ConvectionRoundStatus =
  | ({ status: 'running' } & ConvectionRoundIdentity)
  | { status: ConvectionTerminalStatus;
      runId: string; round?: ConvectionLane; errorMessage?: string };

export interface ConvectionAbortReceipt {
  stopped: true;
  sessionId: string;
  runId: string;
}

export async function readConvectionRound(
  sessionId: string,
): Promise<ConvectionRoundIdentity | null> {
  const state = await readConvectionRoundStatus(sessionId);
  return state?.status === 'running' ? { round: state.round, runId: state.runId } : null;
}

export async function readConvectionRoundStatus(
  sessionId: string,
): Promise<ConvectionRoundStatus | null> {
  const items = await observeAllFeature('convection', {
    view: 'summary', limit: 100, fields: ['phase', 'runId', 'errorCode', 'errorMessage'],
  });
  const item = items.find(candidate => candidate.operationId === sessionId);
  if (!item || item.status === 'idle') return null;
  if (item.status === 'completed' || item.status === 'aborted'
    || item.status === 'failed' || item.status === 'crashed' || item.status === 'waiting') {
    if (!item.runId) throw new Error('中心状态缺少对流终态身份');
    const round = normalizeConvectionRound(item.phase);
    const status = item.status === 'waiting' ? 'paused'
      : item.errorCode === 'CONVECTION_ROUND_PARTIAL' ? 'partial' : item.status;
    return { status, runId: item.runId, ...(round ? { round } : {}),
      ...(item.errorMessage ? { errorMessage: item.errorMessage } : {}) };
  }
  const round = normalizeConvectionRound(item.phase);
  if (!round || !item.runId) throw new Error('中心状态缺少对流轮次身份');
  return { status: 'running', round, runId: item.runId };
}

export async function abortConvectionRound(
  sessionId: string,
  expectedRunId?: string,
): Promise<ConvectionAbortReceipt> {
  const identity = expectedRunId
    ? { runId: expectedRunId }
    : await readConvectionRound(sessionId);
  if (!identity) throw new Error('当前没有运行中的对流轮次');
  return invokeFeature<ConvectionAbortReceipt>('convection', 'abortRound', {
    sessionId, runId: identity.runId,
  });
}
