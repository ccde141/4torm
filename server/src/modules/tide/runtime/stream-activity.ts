import type { ConversationEvent } from '../../../engine/conversation/session-runner-contracts.js';

export interface TideStreamActivity {
  phase: 'waiting' | 'reasoning' | 'streaming' | 'tool-preparing' | 'tool-exec';
  startedAt: number;
  tool?: string;
  argumentChars?: number;
  targetInput?: Record<string, string>;
}

const targetFields = ['filePath', 'file_path', 'path', 'file', 'command', 'target', 'resourceId',
  'resource_id', 'workflowId', 'sessionId', 'discussionId', 'query', 'url', 'seatId', 'workshopId'];

/** Compare execution events only. Token bodies and unrelated tool arguments never enter the status snapshot. */
export function projectTideStreamActivity(previous: TideStreamActivity | undefined, event: ConversationEvent,
  now: number): TideStreamActivity | undefined {
  if (event.type === 'model-request' && event.request.purpose === 'conversation' && event.request.state === 'sent') {
    return { phase: 'waiting', startedAt: Date.parse(event.request.updatedAt) || now };
  }
  if (event.type === 'reasoning' || event.type === 'token') {
    if (!event.content) return previous;
    const phase = event.type === 'reasoning' ? 'reasoning' : 'streaming';
    return previous?.phase === phase ? previous : { phase, startedAt: now };
  }
  if (event.type === 'tool-progress') {
    const sameTool = previous?.phase === 'tool-preparing' && (!previous.tool || !event.tool || previous.tool === event.tool);
    const tool = event.tool || (sameTool ? previous.tool : undefined);
    if (sameTool && previous.tool === tool && previous.argumentChars === event.argumentChars) return previous;
    return { phase: 'tool-preparing', startedAt: sameTool ? previous.startedAt : now,
      tool, argumentChars: event.argumentChars };
  }
  if (event.type === 'tool-call') {
    const input = event.args.input;
    const nested = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
    const targetInput = Object.fromEntries(targetFields.flatMap(key => {
      const value = event.args[key] ?? nested[key];
      return typeof value === 'string' && value.trim() ? [[key, value.trim().slice(0, 400)]] : [];
    }));
    return { phase: 'tool-exec', startedAt: now, tool: event.tool,
      ...(Object.keys(targetInput).length ? { targetInput } : {}) };
  }
  if (event.type === 'tool-result' || event.type === 'done' || event.type === 'error'
    || event.type === 'answer' || event.type === 'ask' || event.type === 'compact-start') return undefined;
  return previous;
}
