import { isCompactionHistory } from '../../../components/common/compaction-history';

interface ReasoningMessage {
  role: string;
  content: string;
  reasoning?: string;
  reasoningContent?: string;
}

/** Checkpoints have per-request thinking before the completed turn has a display aggregate. */
export function displayReasoning(messages: readonly ReasoningMessage[]): Map<number, string> {
  const projected = new Map<number, string>();
  let indices: number[] = [];
  const flush = () => {
    for (const index of indices) {
      const text = messages[index].reasoningContent;
      if (text) projected.set(index, text);
    }
    indices = [];
  };
  for (const [index, message] of messages.entries()) {
    if ((message.role === 'user' && !isToolResult(message.content))
      || (message.role === 'system' && isCompactionHistory(message.content))) flush();
    if (message.role === 'assistant') {
      if (message.reasoning) {
        // A completed aggregate seals only its preceding requests, not later work.
        indices = [];
        projected.set(index, message.reasoning);
      } else indices.push(index);
    }
  }
  flush();
  return projected;
}

function isToolResult(content: string): boolean {
  try {
    const value = JSON.parse(content);
    return value?.type === 'tool_result' && typeof value.name === 'string'
      && typeof value.content === 'string' && typeof value.ok === 'boolean';
  } catch { return false; }
}
