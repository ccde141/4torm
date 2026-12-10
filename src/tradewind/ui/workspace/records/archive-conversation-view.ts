import type { WorkflowRunArchive } from './records-client';
import type { ToolImageRef } from '../../../../engine/tool-media';

export interface ArchiveMessage {
  content: string; source?: string; role?: string; timestamp?: string | number; envelopeId?: string;
  toolName?: string; scope?: 'public' | 'chair';
  toolImages?: ToolImageRef[];
  workNote?: true;
  question?: { options?: string[]; reply?: string; error?: string };
}
export type ArchiveConversationItem = { kind: 'message' | 'question'; message: ArchiveMessage; index: number }
  | { kind: 'tools'; messages: ArchiveMessage[]; index: number };
type Display = { kind: 'messages'; items: ArchiveMessage[] } | { kind: 'fragment'; text: string } | { kind: 'unavailable' };
const MAX_ROW_CARRY = 128 * 1024;

/** Never show an unprojected provider-context fragment, including responses from an older backend. */
export function archiveDisplay(text: string, complete: boolean, kind: WorkflowRunArchive['kind'],
  presentation?: 'public-conversation',
): Display {
  if (kind !== 'output' && presentation !== 'public-conversation') return { kind: 'unavailable' };
  if (complete) {
    try {
      const value: unknown = JSON.parse(text);
      if (Array.isArray(value) && value.length <= 200 && value.every(isMessage)) {
        return { kind: 'messages', items: visibleMessages(value, kind) };
      }
    } catch { /* A bounded, already projected segment can be displayed as text. */ }
  }
  return { kind: 'fragment', text };
}

export function archivePageDisplay(text: string, complete: boolean, kind: WorkflowRunArchive['kind'],
  presentation: 'public-conversation' | undefined, carry = '',
): { display: Display; carry: string } {
  const display = archiveDisplay(text, complete, kind, presentation);
  if (display.kind !== 'fragment' || complete) return { display, carry: '' };

  // The archive endpoint emits JSON.stringify(rows, null, 2). Only top-level rows start and end
  // with exactly two spaces of indentation. Escaped newlines within content cannot match.
  const page = carry + text;
  const messages: ArchiveMessage[] = [];
  let consumed = 0;
  for (const match of page.matchAll(/\n {2}(\{\n[\s\S]*?\n {2}\})(?=,?\n)/g)) {
    consumed = match.index + match[0].length;
    try {
      const message: unknown = JSON.parse(match[1]);
      if (isMessage(message)) messages.push(message);
    } catch { /* The original page remains available for unrecognized content. */ }
  }
  const remaining = page.slice(consumed);
  const rowStart = remaining.lastIndexOf('\n  {\n');
  const tail = rowStart >= 0 && remaining.length - rowStart <= MAX_ROW_CARRY
    ? remaining.slice(rowStart) : remaining.slice(-4);
  const items = visibleMessages(messages, kind);
  return { display: items.length ? { kind: 'messages', items } : display, carry: tail };
}

function visibleMessages(items: ArchiveMessage[], kind: WorkflowRunArchive['kind']) {
  return kind === 'output' ? items : items.filter(item => ['user', 'assistant', 'tool'].includes(item.role ?? ''));
}

function isMessage(value: unknown): value is ArchiveMessage {
  return !!value && typeof value === 'object' && 'content' in value && typeof value.content === 'string';
}

/** Fold confirmed work notes with tools, preserving human-interaction boundaries. */
export function archiveConversationItems(messages: ArchiveMessage[], nodeContext = false): ArchiveConversationItem[] {
  const items: ArchiveConversationItem[] = [];
  messages.forEach((message, index) => {
    const previous = items.at(-1);
    if (nodeContext && message.role === 'assistant' && message.question) {
      items.push({ kind: 'question', message, index });
    } else if (message.role !== 'tool' && !(nodeContext && message.role === 'assistant' && message.workNote)) {
      items.push({ kind: 'message', message, index });
    } else if (previous?.kind === 'tools' && previous.messages[0].scope === message.scope) {
      previous.messages.push(message);
    } else {
      items.push({ kind: 'tools', messages: [message], index });
    }
  });
  return items;
}
