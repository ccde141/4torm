import { parseTextToolResponse, parseTextToolResult } from '../../../engine/shared/text-tool-protocol.js';
import { record } from './history-storage.js';
import { readToolImageRefs } from '../../../engine/shared/tool-media-store.js';
import type { ToolImageRef } from '../../../engine/shared/types.js';
import { nodeToolWasExecuted } from '../../../engine/tradewind/execution/node-history-view.js';

interface VisibleMessage {
  role: 'user' | 'assistant' | 'tool';
  content: string;
  source?: string;
  toolName?: string;
  scope?: 'public' | 'chair';
  timestamp?: string | number;
  toolImages?: ToolImageRef[];
  workNote?: true;
  question?: { options?: string[]; reply?: string; error?: string };
}

interface ArchiveToolResult { content: string; ok?: boolean; index?: number }

/** Persisted provider context stays on disk; record views receive only conversation fields. */
export function projectArchivedConversation(value: unknown, meeting: boolean, includeChairMessages = true): VisibleMessage[] {
  if (!meeting) return projectMessages(Array.isArray(value) ? value : []);
  if (Array.isArray(value)) return projectMessages(value, 'public');
  if (!record(value)) return [];
  const publicMessages = projectMessages(Array.isArray(value.publicMessages) ? value.publicMessages : [], 'public');
  return includeChairMessages && Array.isArray(value.chairMessages)
    ? [...publicMessages, ...projectMessages(value.chairMessages, 'chair')] : publicMessages;
}

function projectMessages(messages: unknown[], scope?: VisibleMessage['scope']): VisibleMessage[] {
  const visible: VisibleMessage[] = [];
  const toolNames = new Map<string, string>();
  const consumed = new Set<number>();
  for (const [index, message] of messages.entries()) {
    if (consumed.has(index) || !record(message) || typeof message.content !== 'string' || message.role === 'system') continue;
    const speaker = typeof message.speaker === 'string' ? message.speaker : undefined;
    if (speaker?.startsWith('[系统信息') || isInjectedInput(message)) continue;
    const role = message.role === 'user' || message.role === 'assistant' || message.role === 'tool' ? message.role
      : scope === 'public' && speaker ? 'assistant' : undefined;
    if (!role) continue;
    const base = { ...(scope ? { scope } : {}), ...(speaker ? { source: speaker } : {}),
      ...(message.toolImages !== undefined ? { toolImages: readToolImageRefs(message.toolImages) } : {}),
      ...(typeof message.timestamp === 'string' || typeof message.timestamp === 'number' ? { timestamp: message.timestamp } : {}) };
    const parsedResult = role === 'user' ? parseTextToolResult(message.content) : undefined;
    if (parsedResult) {
      visible.push({ ...base, role: 'tool', toolName: parsedResult.name, content: parsedResult.content });
      continue;
    }
    if (role === 'tool') {
      visible.push({ ...base, role, content: message.content,
        ...(typeof message.toolCallId === 'string' && toolNames.has(message.toolCallId)
          ? { toolName: toolNames.get(message.toolCallId) } : {}) });
      continue;
    }
    const parsed = role === 'assistant' ? parseTextToolResponse(message.content) : undefined;
    let assistant: VisibleMessage | undefined;
    if (parsed?.kind === 'tool-call') {
      const next = messages[index + 1];
      const result = !scope && record(next) && next.role === 'user' && typeof next.content === 'string'
        ? parseTextToolResult(next.content) : undefined;
      const paired = result?.name === parsed.name ? result : undefined;
      const question = !scope && parsed.name === 'ask' ? archiveQuestion(parsed.arguments, paired) : undefined;
      if (question) {
        if (paired) consumed.add(index + 1);
        visible.push({ ...base, ...question });
      } else {
        const preceding = visible.at(-1);
        const storedPreceding = messages[index - 1];
        if (nodeToolWasExecuted(paired?.content, paired?.ok) && preceding?.role === 'assistant' && !preceding.question
          && record(storedPreceding) && storedPreceding.role === 'assistant' && storedPreceding.content === preceding.content) {
          preceding.workNote = true;
        }
        visible.push({ ...base, role: 'tool', toolName: parsed.name, content: JSON.stringify(parsed.arguments, null, 2) });
      }
    } else if (parsed?.kind !== 'invalid' && message.content) {
      const row: VisibleMessage = { ...base, role, content: parsed?.kind === 'final' ? parsed.content : message.content };
      visible.push(row);
      if (role === 'assistant') assistant = row;
    }
    if (role === 'assistant' && Array.isArray(message.toolCalls)) {
      const results = scope ? undefined : nativeArchiveResults(messages, index + 1);
      let asked = false;
      for (const call of message.toolCalls) {
        if (!record(call)) continue;
        const name = typeof call.name === 'string' ? call.name : typeof call.tool === 'string' ? call.tool : undefined;
        if (!name) continue;
        if (typeof call.id === 'string') toolNames.set(call.id, name);
        const args = typeof call.arguments === 'string' ? call.arguments
          : record(call.args) ? JSON.stringify(call.args, null, 2) : '';
        if (results) {
          const nativeResult = typeof call.id === 'string' ? results.get(call.id) : undefined;
          if (typeof call.id === 'string') results.delete(call.id);
          const result = nativeResult ?? (typeof call.result === 'string' ? { content: call.result, ok: call.ok !== false } : undefined);
          const question = name === 'ask' ? archiveQuestion(decodeArchiveArguments(args), result) : undefined;
          if (question) {
            if (nativeResult?.index !== undefined) consumed.add(nativeResult.index);
            visible.push({ ...base, ...question });
            asked = true;
            continue;
          }
          if (assistant && !asked && nodeToolWasExecuted(result?.content, result?.ok)) assistant.workNote = true;
        }
        const content = [args, typeof call.result === 'string' ? call.result : ''].filter(Boolean).join('\n\n');
        visible.push({ ...base, role: 'tool', toolName: name, content,
          ...(call.toolImages !== undefined ? { toolImages: readToolImageRefs(call.toolImages) } : {}) });
      }
    }
  }
  return visible;
}

function nativeArchiveResults(messages: unknown[], start: number) {
  const results = new Map<string, ArchiveToolResult>();
  for (let index = start; index < messages.length; index++) {
    const message = messages[index];
    if (!record(message) || message.role !== 'tool') break;
    if (typeof message.toolCallId === 'string' && typeof message.content === 'string' && !results.has(message.toolCallId)) {
      results.set(message.toolCallId, { content: message.content, ok: message.toolOk !== false, index });
    }
  }
  return results;
}

function decodeArchiveArguments(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text);
    return record(value) ? value : {};
  } catch { return {}; }
}

function archiveQuestion(args: Record<string, unknown>, result: ArchiveToolResult | undefined): VisibleMessage | undefined {
  if (typeof args.question !== 'string' || !args.question.trim()) return undefined;
  let options: unknown = args.options;
  if (typeof options === 'string') {
    try { options = JSON.parse(options); } catch { options = undefined; }
  }
  const labels = Array.isArray(options) ? options.filter((option): option is string => typeof option === 'string' && !!option.trim()) : [];
  return { role: 'assistant', content: args.question, question: {
    ...(labels.length ? { options: labels } : {}),
    ...(result ? result.ok === false ? { error: result.content } : { reply: result.content } : {}),
  } };
}

function isInjectedInput(message: Record<string, unknown>): boolean {
  return message.role === 'user' && typeof message.content === 'string'
    && message.content.trimStart().startsWith('[系统信息');
}
