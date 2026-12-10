import type { ChatSession } from '../../store/chat';
import type { ChatMessage } from '../../types';
import type { TaskBoard } from '../../utils/taskboard';
import type { ProjectionEffect } from './monsoon-projection';
import type { MonsoonBrowserEvent } from './sse-events';

const FLUSH_INTERVAL_MS = 80;

export interface StreamFlusher {
  update(messages: ChatMessage[], mode: NonNullable<ProjectionEffect['flush']>): void;
  finish(messages: ChatMessage[]): void;
  cancel(): void;
}

/** A stream can publish periodically until a terminal or recovery path takes over. */
export function createStreamFlusher(emit: (messages: ChatMessage[]) => void): StreamFlusher {
  let lastFlushAt = Number.NEGATIVE_INFINITY;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: ChatMessage[] | undefined;
  let closed = false;

  function clearTimer() {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
  }

  function flush() {
    const messages = pending;
    pending = undefined;
    if (closed || !messages) return;
    lastFlushAt = Date.now();
    emit([...messages]);
  }

  function cancel() {
    closed = true;
    clearTimer();
    pending = undefined;
  }

  return {
    update(messages, mode) {
      if (closed) return;
      pending = messages;
      if (mode === 'immediate') {
        clearTimer();
        flush();
        return;
      }
      if (timer !== undefined) return;
      const wait = FLUSH_INTERVAL_MS - (Date.now() - lastFlushAt);
      if (wait <= 0) flush();
      else timer = setTimeout(() => { timer = undefined; flush(); }, wait);
    },
    finish(messages) {
      if (closed) return;
      cancel();
      emit([...messages]);
    },
    cancel,
  };
}

export function applyStreamProjectionEffects(
  session: ChatSession,
  event: MonsoonBrowserEvent,
  effect: ProjectionEffect,
  refresh: () => void,
  onTaskboard?: (board: TaskBoard | null) => void,
): void {
  if (effect.revision !== undefined) session.revision = Math.max(session.revision ?? 0, effect.revision);
  if (Object.hasOwn(effect, 'taskboard')) onTaskboard?.(effect.taskboard ?? null);
  const hasUsage = Object.hasOwn(effect, 'usage');
  if (hasUsage) {
    if (effect.usage) session.tokenUsage = effect.usage;
    else delete session.tokenUsage;
  }
  if (hasUsage || event.type === 'model-request' || event.type === 'current-input') refresh();
}
