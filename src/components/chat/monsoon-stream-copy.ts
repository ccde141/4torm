import { chatZh } from '../../i18n/chat-messages';
import type { MessageKey } from '../../i18n/locale';
import { selectStreamMicrocopy } from '../../lib/stream-feedback';
import type { StreamPhase } from './stream-status';

const keys = Object.keys(chatZh) as (keyof typeof chatZh)[];
const waitFast = keys.filter(key => key.startsWith('chat.stream.wait.fast'));
const waitSlow = keys.filter(key => key.startsWith('chat.stream.wait.slow'));
const reasoning = keys.filter(key => key.startsWith('chat.stream.reasoning.'));
const output = keys.filter(key => key.startsWith('chat.stream.output.'));

export const streamFactKey: Record<StreamPhase, MessageKey> = {
  'llm-waiting': 'chat.stream.fact.waiting',
  reasoning: 'chat.stream.fact.reasoning',
  'model-output': 'chat.stream.fact.output',
  queued: 'chat.stream.fact.queued',
  'tool-preparing': 'chat.stream.fact.toolPreparing',
  'tool-exec': 'chat.stream.fact.toolRunning',
  'team-waiting': 'chat.stream.fact.teamWaiting',
  'delegation-waiting': 'chat.stream.fact.delegationWaiting',
  'memory-recalling': 'chat.stream.fact.memoryRecalling',
};

export function monsoonStreamCopy(phase: StreamPhase, seconds: number, seed?: string | number): MessageKey {
  const copy = phase === 'llm-waiting' ? selectStreamMicrocopy(seconds, waitFast, waitSlow, seed)
    : phase === 'reasoning' ? selectStreamMicrocopy(seconds, reasoning, [], seed)
    : phase === 'model-output' ? selectStreamMicrocopy(seconds, output, [], seed) : undefined;
  return copy ?? streamFactKey[phase];
}
