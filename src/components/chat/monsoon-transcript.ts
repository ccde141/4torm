import { executionCompactions } from '../../engine/chat/execution-segments';
import { findLatestAnswerableAsk } from '../../engine/chat/pending-ask';
import type { ChatMessage } from '../../types';
import { collaborationActivityTimeline, type CollaborationActivity } from './collaboration-timeline';
import { historyWindow } from './history-window';
import { memoryReferencesByHuman } from './memory-references';

export type MonsoonTranscriptRow =
  | { kind: 'message'; message: ChatMessage; inlineInputs: boolean; compactionMarkers?: ChatMessage[];
    dispatches?: ReadonlyMap<number, CollaborationDispatch> }
  | { kind: 'collaboration'; activity: CollaborationActivity; related: readonly CollaborationActivity[] };

interface CollaborationDispatch {
  activity: CollaborationActivity;
  objective?: string;
}

/** Plan display ownership without rewriting any saved message or synthesizing collaboration facts. */
export function projectMonsoonTranscript(messages: ChatMessage[], activity: readonly CollaborationActivity[],
  streaming: boolean, limit: number, editingMessageId?: string | null) {
  const window = historyWindow(messages, streaming, limit);
  const inlineTurns = new Set(window.messages.filter(message => message.role === 'assistant'
    && !message.ask && !message.toolCall && message.id !== editingMessageId).map(message => message.id));
  const { byAssistant } = executionCompactions(messages);
  const inlineMarkers = new Set<string>();
  for (const [assistantId, markers] of byAssistant) {
    if (!inlineTurns.has(assistantId)) continue;
    for (const marker of markers) inlineMarkers.add(marker.id);
  }
  const timeline = collaborationActivityTimeline(window.messages, activity, window.hiddenCount > 0);
  const { byMessage, claimed } = dispatchAnchors(window.messages, activity, editingMessageId);
  const rows: MonsoonTranscriptRow[] = [];
  for (const row of timeline.rows) {
    if (row.kind === 'collaboration') {
      if (!claimed.has(row.activity.collaborationId)) {
        rows.push({ ...row, related: timeline.details.get(row.activity.collaborationId) ?? [] });
      }
    } else if (!inlineMarkers.has(row.message.id)) {
      const inlineTurn = inlineTurns.has(row.message.id);
      const dispatches = byMessage.get(row.message.id);
      rows.push({ ...row, inlineInputs: inlineTurn && !!row.message.activitySequence?.length,
        compactionMarkers: inlineTurn ? byAssistant.get(row.message.id) : undefined,
        ...(dispatches ? { dispatches } : {}) });
    }
  }
  return {
    rows, collaborationRecords: timeline.details, hiddenCount: window.hiddenCount, memories: memoryReferencesByHuman(messages),
    latestAsk: findLatestAnswerableAsk(messages),
  };
}

function dispatchAnchors(messages: ChatMessage[], activity: readonly CollaborationActivity[], editingMessageId?: string | null) {
  const dispatched = new Map(activity.filter(event => event.stage === 'dispatched').map(event => [event.collaborationId, event]));
  const byMessage = new Map<string, Map<number, CollaborationDispatch>>();
  const claimed = new Set<string>();
  if (!dispatched.size) return { byMessage, claimed };

  for (const message of messages) {
    if (message.role !== 'assistant' || message.ask || message.id === editingMessageId) continue;
    const remember = (index: number, result: string | undefined, args: Record<string, unknown>) => {
      const id = delegationReceiptId(result);
      const event = id && dispatched.get(id);
      if (!id || !event || claimed.has(id) || args?.feature !== event.target.feature) return;
      const objective = typeof args.objective === 'string' ? args.objective.trim().split('\n', 1)[0].slice(0, 180) : undefined;
      const anchors = byMessage.get(message.id) ?? new Map<number, CollaborationDispatch>();
      anchors.set(index, { activity: event, objective });
      byMessage.set(message.id, anchors);
      claimed.add(id);
    };
    const call = message.toolCall;
    if (call) {
      if (call.toolName === 'start_delegation' && call.status === 'success') remember(0, call.result, call.params);
      continue;
    }
    // Activity-backed turns can have an older tool array whose entries are absent from the rendered sequence.
    const indexes = message.activitySequence?.length
      ? new Set(message.activitySequence.flatMap(item => item.kind === 'tool' ? [item.index] : [])) : undefined;
    message.toolSteps?.forEach((step, index) => {
      if (step.tool === 'start_delegation' && step.status === 'done' && (!indexes || indexes.has(index))) {
        remember(index, step.result, step.args);
      }
    });
  }
  return { byMessage, claimed };
}

function delegationReceiptId(result: string | undefined): string | undefined {
  if (!result) return;
  try {
    const value: unknown = JSON.parse(result);
    if (!value || typeof value !== 'object' || !('id' in value) || typeof value.id !== 'string') return;
    return value.id;
  } catch {
    // Older or incomplete tool output remains visible through the regular tool renderer.
    return;
  }
}
