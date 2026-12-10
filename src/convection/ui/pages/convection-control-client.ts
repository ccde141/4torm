import { invokeFeature } from '../../../api/collaboration';
export { abortConvectionRound as stopConvectionRound } from './convection-runtime';

export interface ConvectionPlanInput {
  mode: 'single' | 'round' | 'multi';
  speakerIds?: string[];
  rounds?: number;
}

export interface ConvectionPlanSnapshot {
  mode: ConvectionPlanInput['mode'];
  runId: string;
  state: 'running' | 'pause_pending' | 'paused';
  roundIndex: number;
  totalRounds: number;
  currentStepIndex: number;
  steps: Array<{ agentId: string; roundIndex: number;
    state: 'waiting' | 'speaking' | 'completed' | 'failed' | 'skipped' }>;
}

export interface ConvectionSessionReceipt {
  id: string;
  title: string;
  [key: string]: unknown;
}

export interface ResetContextReceipt {
  ok: true;
  mode: 'clean' | 'summary';
  archived: string;
  summary?: string;
  summaryFailed: boolean;
}

export function createConvectionSession(input: {
  chairAgentId: string;
  participantAgentIds: string[];
  topic?: string;
  title?: string;
}): Promise<ConvectionSessionReceipt> {
  return invokeFeature('convection', 'createSession', input);
}

export function renameConvectionSession(sessionId: string, title: string): Promise<unknown> {
  return invokeFeature('convection', 'renameSession', { sessionId, title });
}

export function updateConvectionTopic(sessionId: string, topic: string): Promise<unknown> {
  return invokeFeature('convection', 'updateTopic', { sessionId, topic });
}

export function pauseConvectionRound(sessionId: string, runId: string): Promise<unknown> {
  return invokeFeature('convection', 'pauseRound', { sessionId, runId });
}

export function resumeConvectionRound(sessionId: string, runId: string): Promise<{ runId: string }> {
  return invokeFeature('convection', 'resumeRound', { sessionId, runId });
}

export function joinConvectionSession(sessionId: string, agentId: string): Promise<{ participantAgentIds: string[] }> {
  return invokeFeature('convection', 'joinSession', { sessionId, agentId });
}

export function leaveConvectionSession(sessionId: string, agentId: string): Promise<{ participantAgentIds: string[] }> {
  return invokeFeature('convection', 'leaveSession', { sessionId, agentId });
}

export function reorderConvectionSession(
  sessionId: string,
  participantAgentIds: string[],
): Promise<{ participantAgentIds: string[] }> {
  return invokeFeature('convection', 'reorderSession', { sessionId, participantAgentIds });
}

export function setConvectionChair(sessionId: string, agentId: string): Promise<{ chairAgentId: string }> {
  return invokeFeature('convection', 'setChair', { sessionId, agentId });
}

export function deleteConvectionSession(sessionId: string): Promise<unknown> {
  return invokeFeature('convection', 'deleteSession', { sessionId });
}

export function editConvectionMessage(
  sessionId: string,
  messageId: string,
  content: string,
): Promise<unknown> {
  return invokeFeature('convection', 'editMessage', { sessionId, messageId, content });
}

export function deleteConvectionMessage(sessionId: string, messageId: string): Promise<unknown> {
  return invokeFeature('convection', 'deleteMessage', { sessionId, messageId });
}

export function resetConvectionContext(
  sessionId: string,
  mode: 'clean' | 'summary',
  signal?: AbortSignal,
): Promise<ResetContextReceipt> {
  return invokeFeature('convection', 'resetContext', { sessionId, mode }, undefined, { signal });
}

export function compactConvectionContext(sessionId: string, signal?: AbortSignal): Promise<ResetContextReceipt> {
  return invokeFeature('convection', 'compactContext', { sessionId }, undefined, { signal });
}

export function compactConvectionChairContext(sessionId: string, signal?: AbortSignal): Promise<ResetContextReceipt> {
  return invokeFeature('convection', 'compactChairContext', { sessionId }, undefined, { signal });
}

export function resetConvectionChairContext(sessionId: string, signal?: AbortSignal): Promise<ResetContextReceipt> {
  return invokeFeature('convection', 'resetChairContext', { sessionId }, undefined, { signal });
}

export function openConvectionWorkspace(
  sessionId: string,
): Promise<{ ok: true; path: string }> {
  return invokeFeature('convection', 'openWorkspace', { sessionId });
}
