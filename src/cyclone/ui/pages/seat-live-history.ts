import type { DisplayMessage } from './messageDisplay';
import { answeredSeatQuestionIndex } from './cyclone-reply-sequence';

/** A complete live projection owns its matching turn; checkpoints must not create a second bubble. */
export function seatHistoryBeforeLive(history: DisplayMessage[], input: DisplayMessage | null,
  completeLive: boolean): DisplayMessage[] {
  if (!completeLive || !input) return history;
  const start = input.inputMessageId ? history.findLastIndex(message => message.role === 'user'
    && message.inputMessageId === input.inputMessageId) : answeredSeatQuestionIndex(history, input);
  if (start < 0 || history.slice(start + 1).some(message => message.role !== 'assistant')) return history;
  return history.slice(0, start + 1);
}
