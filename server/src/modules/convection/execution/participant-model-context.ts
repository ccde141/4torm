import { serializeCompactionMessages } from '../../../engine/shared/compaction/index.js';
import type { ContextMessage } from '../../../engine/shared/types.js';
import type { LLMCaller } from '../../../engine/shared/react/native-loop.js';
import { parseTextToolResponse } from '../../../engine/shared/text-tool-protocol.js';

/** Preserve only this participant's effective continuation, independently of its full display trace. */
export function convectionParticipantModelContext(caller: LLMCaller, messages: ContextMessage[],
  publicCount: () => number) {
  let latest = '';
  let publicAnswer = '';
  let toolResponse = false;
  const llm: LLMCaller = { ...caller, call: async (history, options, onChunk, signal, tools, onReasoning, onToolProgress) => {
    latest = '';
    toolResponse = false;
    const result = await caller.call(history, options, chunk => { latest += chunk; onChunk?.(chunk); },
      signal, tools, onReasoning, onToolProgress);
    latest = result.content;
    toolResponse = !!result.toolCalls?.length || parseTextToolResponse(result.content).kind === 'tool-call';
    if (toolResponse) publicAnswer = '';
    else publicAnswer += latest;
    return result;
  } };
  return { llm, finalAnswer: () => publicAnswer.trim(), project(enabled: boolean): string | undefined {
    if (!enabled) return undefined;
    const context = messages.slice(1 + publicCount());
    const last = context.at(-1);
    if (latest && !toolResponse && !(last?.role === 'assistant' && last.content.endsWith(latest))) {
      context.push({ role: 'assistant', content: latest });
    }
    return serializeCompactionMessages(context);
  } };
}
