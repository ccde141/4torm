import type { ConvectionToolStep, ConvectionTurnMessage } from './ConvectionTurnCard';
import type { ConvectionUsage } from './convection-token-usage';
import { compactionActivity, type CompactionActivity } from '../../../components/common/compaction-activity';
import type { ToolImageRef } from '../../../engine/tool-media';
import type { ModelRequestUsage } from '../../../lib/model-usage';
import type { ConvectionCompactionBoundary } from './convection-compaction-segments';
import { markConvectionPhase } from './convection-stream-feedback';

/** A broken request is not evidence of rollback; keep its checking message until a saved terminal arrives. */
export function restoreConvectionCompaction(current: CompactionActivity | undefined,
  stored: unknown): CompactionActivity | undefined {
  const next = compactionActivity(stored);
  if (current?.id === next?.id && current?.phase !== 'running' && next?.phase === 'running') return current;
  return next?.phase === 'running' && current?.phase === 'running' && current.message
    ? { ...next, message: current.message } : next;
}

export interface ExternalChairMessage {
  role: string;
  content: string;
  streaming?: boolean;
  reasoning?: string;
  waitingInfo?: ConvectionTurnMessage['waitingInfo'];
  streamFeedback?: ConvectionTurnMessage['streamFeedback'];
  timestamp?: string;
}

export type ExternalRoundEvent =
  | { type: 'model-request'; request: ModelRequestUsage }
  | { type: 'agent-start' | 'token' | 'reasoning' | 'agent-done' | 'agent-failed'
      | 'heartbeat' | 'tool-progress' | 'tool-call' | 'tool-result'; agentId: string; label: string;
      chunk?: string; content?: string; rawContent?: string; reasoning?: string; message?: string;
      tool?: string; args?: Record<string, unknown>; result?: string;
      toolImages?: ToolImageRef[];
      toolCalls?: Array<{ tool: string; args: Record<string, unknown>; result?: string; toolImages?: ToolImageRef[] }>;
      compactions?: ConvectionCompactionBoundary[]; displayContent?: string;
      phase?: 'llm-waiting' | 'tool-exec'; elapsed?: number; argumentChars?: number }
  | { type: 'chair-token' | 'chair-reasoning' | 'chair-done'; chunk?: string; content?: string }
  | { type: 'notice'; message: string }
  | { type: 'compaction-notice'; message: string }
  | { type: 'input-accepted' }
  | { type: 'usage'; usage: ConvectionUsage | null }
  | { type: 'compact-start' | 'compact-done' | 'compact-failed'; id?: string;
      operation?: 'compact' | 'reset'; startedAt?: number; updatedAt?: number; aborted?: boolean; message?: string;
      agentId?: string; boundary?: ConvectionCompactionBoundary; summary?: string }
  | { type: 'error'; message?: string };

/** A durable compression checkpoint and the live draft describe the same participant turn. */
export function restoreConvectionPublicDraft(messages: ConvectionTurnMessage[],
  live?: { speaker: string; content: string; complete?: boolean }): ConvectionTurnMessage[] {
  const index = messages.findLastIndex(message => message.execution?.status === 'running'
    && (!live || message.speaker === live.speaker));
  if (index >= 0) return updateMessage(messages, index, { streaming: true,
    ...(live?.complete === false ? { content: live.content, displayContent: live.content } : {}) });
  return live?.complete === false ? [...messages, { speaker: live.speaker, content: live.content, streaming: true }] : messages;
}

function lastSpeaker(messages: ConvectionTurnMessage[], event: ExternalRoundEvent): number {
  if (!('agentId' in event) || !('label' in event)) return -1;
  return messages.findLastIndex(message => message.streaming
    && (message.agentId === event.agentId
      || (!message.agentId && message.speaker === event.label)));
}

function updateMessage(messages: ConvectionTurnMessage[], index: number,
  patch: Partial<ConvectionTurnMessage>): ConvectionTurnMessage[] {
  return messages.map((message, position) => position === index ? { ...message, ...patch } : message);
}

function ensureSpeaker(messages: ConvectionTurnMessage[], event: ExternalRoundEvent):
  [ConvectionTurnMessage[], number] {
  const existing = lastSpeaker(messages, event);
  if (existing >= 0) return [messages, existing];
  if (!('agentId' in event) || !('label' in event)) return [messages, -1];
  const next = [...messages, { agentId: event.agentId, speaker: event.label,
    content: '', streaming: true, timestamp: new Date().toISOString(),
    streamFeedback: markConvectionPhase(undefined, 'llm-waiting') }];
  return [next, next.length - 1];
}

export function applyExternalPublicEvent(
  messages: ConvectionTurnMessage[], event: ExternalRoundEvent,
): ConvectionTurnMessage[] {
  if (event.type === 'notice' || event.type === 'error') {
    return [...messages, { speaker: '系统', content: event.message ?? '',
      timestamp: new Date().toISOString() }];
  }
  if (event.type === 'compact-done' && event.boundary) {
    const boundary = event.boundary;
    return messages.map(message => message.streaming && (!event.agentId || message.agentId === event.agentId)
      && !message.compactions?.some(item => item.id === boundary.id)
      ? { ...message, displayContent: message.content, compactions: [...(message.compactions ?? []), boundary] } : message);
  }
  if (event.type === 'compact-start' || event.type === 'compact-done' || event.type === 'compact-failed') return messages;
  if (!('agentId' in event) || !('label' in event)) return messages;
  const [current, index] = ensureSpeaker(messages, event);
  if (index < 0 || event.type === 'agent-start') return current;
  const item = current[index];
  if (event.type === 'token') return updateMessage(current, index,
    { content: item.content + (event.chunk ?? ''), waitingInfo: undefined,
      streamFeedback: markConvectionPhase(item.streamFeedback, 'model-output') });
  if (event.type === 'reasoning') return updateMessage(current, index,
    { reasoning: (item.reasoning ?? '') + (event.chunk ?? ''), waitingInfo: undefined,
      streamFeedback: markConvectionPhase(item.streamFeedback, 'reasoning') });
  if (event.type === 'heartbeat' && event.phase) {
    const activeTool = event.phase === 'tool-exec' ? item.toolCalls?.findLast(tool => tool.status === 'running') : undefined;
    return updateMessage(current, index, { waitingInfo: { phase: event.phase, elapsed: event.elapsed ?? 0 },
      streamFeedback: markConvectionPhase(item.streamFeedback, event.phase, { elapsed: event.elapsed,
        tool: activeTool?.tool, args: activeTool?.args }) });
  }
  if (event.type === 'tool-progress') return updateMessage(current, index,
    { waitingInfo: undefined, streamFeedback: markConvectionPhase(item.streamFeedback, 'tool-preparing',
      { tool: event.tool, elapsed: event.elapsed, argumentChars: event.argumentChars }) });
  if (event.type === 'tool-call') return updateMessage(current, index,
    { toolCalls: [...(item.toolCalls ?? []), { tool: event.tool ?? '',
      args: event.args ?? {}, status: 'running' }], waitingInfo: undefined,
      streamFeedback: markConvectionPhase(item.streamFeedback, 'tool-exec', { tool: event.tool, args: event.args }) });
  if (event.type === 'tool-result') return updateMessage(current, index,
    { toolCalls: finishTool(item.toolCalls ?? [], event.tool ?? '', event.result ?? '', event.toolImages),
      waitingInfo: undefined, streamFeedback: markConvectionPhase(item.streamFeedback, 'llm-waiting') });
  if (event.type === 'agent-failed') return updateMessage(current, index,
    { execution: { status: 'failed', message: event.message }, displayContent: item.content,
      toolCalls: item.toolCalls?.map(tool => tool.status === 'running' || tool.status === 'pending'
        ? { ...tool, status: 'unresolved' } : tool),
      streaming: false, waitingInfo: undefined, streamFeedback: undefined });
  return updateMessage(current, index, { content: event.content ?? '',
    rawContent: event.rawContent ?? item.content, reasoning: event.reasoning ?? item.reasoning,
    execution: undefined, streaming: false, waitingInfo: undefined, streamFeedback: undefined,
    ...(event.compactions?.length ? { compactions: event.compactions, displayContent: event.displayContent ?? item.content } : {}),
    toolCalls: event.toolCalls?.map(tool => ({ ...tool, status: 'done' as const })) });
}

function finishTool(tools: ConvectionToolStep[], name: string, result: string, toolImages?: ToolImageRef[]): ConvectionToolStep[] {
  return tools.map(tool => tool.tool === name && tool.status === 'running'
    ? { ...tool, result, toolImages, status: 'done' } : tool);
}

export function applyExternalChairEvent(
  messages: ExternalChairMessage[], event: ExternalRoundEvent,
): ExternalChairMessage[] {
  if (event.type !== 'agent-start' && event.type !== 'chair-token' && event.type !== 'chair-reasoning'
    && event.type !== 'chair-done' && event.type !== 'heartbeat') return messages;
  const next = ensureChair(messages);
  const index = next.length - 1;
  const last = next[index];
  if (event.type === 'agent-start' && !last.streamFeedback) return replaceChair(next, index,
    { streamFeedback: markConvectionPhase(undefined, 'llm-waiting') });
  if (event.type === 'chair-token') return replaceChair(next, index,
    { content: last.content + (event.chunk ?? ''), waitingInfo: undefined,
      streamFeedback: markConvectionPhase(last.streamFeedback, 'model-output') });
  if (event.type === 'chair-reasoning') return replaceChair(next, index,
    { reasoning: (last.reasoning ?? '') + (event.chunk ?? ''), waitingInfo: undefined,
      streamFeedback: markConvectionPhase(last.streamFeedback, 'reasoning') });
  if (event.type === 'heartbeat' && event.phase) return replaceChair(next, index,
    { waitingInfo: { phase: event.phase, elapsed: event.elapsed ?? 0 },
      streamFeedback: markConvectionPhase(last.streamFeedback, event.phase, { elapsed: event.elapsed }) });
  if (event.type === 'chair-done') return replaceChair(next, index,
    { content: event.content ?? '', streaming: false, waitingInfo: undefined, streamFeedback: undefined });
  return next;
}

function ensureChair(messages: ExternalChairMessage[]): ExternalChairMessage[] {
  if (messages.at(-1)?.role === 'assistant' && messages.at(-1)?.streaming) return messages;
  return [...messages, { role: 'assistant', content: '', streaming: true,
    timestamp: new Date().toISOString() }];
}

function replaceChair(messages: ExternalChairMessage[], index: number,
  patch: Partial<ExternalChairMessage>): ExternalChairMessage[] {
  return messages.map((message, position) => position === index ? { ...message, ...patch } : message);
}
