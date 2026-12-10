import { appendActivityText, appendActivityTool } from '../../../engine/chat/activity-sequence';
import type { ChatMessage, ToolStep } from '../../../types';

export type NodeWorkItem =
  | { kind: 'note'; content: string }
  | { kind: 'tool'; index: number; step: ToolStep };

type NodeTurnPart =
  | { kind: 'work'; key: string; items: NodeWorkItem[] }
  | { kind: 'answer'; key: string; content: string }
  | { kind: 'question'; key: string; step: ToolStep; question: string };

export function nodeQuestionText(tool: string, args: Record<string, unknown>): string {
  return tool === 'ask' && typeof args.question === 'string' ? args.question.trim() : '';
}

function observedText(message: ChatMessage): string[] {
  return (message.activitySequence ?? []).flatMap(item => item.kind === 'text' ? [item.content] : []);
}

/** Retain the text the user saw before this call, using its original display position. */
export function recordNodeToolBoundary(message: ChatMessage, toolIndex: number): ChatMessage {
  const recordedLength = observedText(message).join('').length;
  return appendActivityTool(appendActivityText(message, message.content.slice(recordedLength)), toolIndex);
}

/** Native final frames can repeat all tool-preceding prose; the text protocol returns only the last reply. */
export function finishNodeAnswer(message: ChatMessage, finalText: string): ChatMessage {
  const recorded = observedText(message);
  const prefix = recorded.join('');
  const publishedTail = message.content.slice(prefix.length).trim();
  const answer = finalText.trim();
  if (!answer || answer === publishedTail) return message;
  const aggregatePrefix = recorded.map(text => text.trim()).filter(Boolean).join('\n\n');
  const last = message.activitySequence?.at(-1);
  const lastStep = last?.kind === 'tool' ? message.toolSteps?.[last.index] : undefined;
  if (!publishedTail && lastStep && nodeQuestionText(lastStep.tool, lastStep.args)
    && (answer === aggregatePrefix || answer === recorded.at(-1)?.trim())) return message;
  const tail = aggregatePrefix && answer.startsWith(aggregatePrefix + '\n\n')
    ? answer.slice(aggregatePrefix.length).trimStart() : answer;
  return tail === publishedTail ? message : { ...message, content: prefix + tail };
}

export function projectNodeTurn(message: ChatMessage): NodeTurnPart[] {
  const parts: NodeTurnPart[] = [];
  let work: NodeWorkItem[] = [];
  let text = '';
  let consumed = 0;
  let afterTool = 0;
  let phase = 0;
  const flush = () => {
    if (work.length) parts.push({ kind: 'work', key: `work/${phase}`, items: work });
    if (text.trim()) parts.push({ kind: 'answer', key: `answer/${afterTool}`, content: text.replace(/^(?:[ \t]*\r?\n)+/, '') });
    work = [];
    text = '';
  };

  for (const item of message.activitySequence ?? []) {
    if (item.kind === 'text') {
      text += item.content;
      consumed += item.content.length;
    }
    if (item.kind !== 'tool') continue;
    const step = message.toolSteps?.[item.index];
    if (!step) continue;
    const question = nodeQuestionText(step.tool, step.args);
    if (question) {
      flush();
      parts.push({ kind: 'question', key: `question/${item.index}`, step, question });
      phase = item.index + 1;
    } else {
      if (!('unexecuted' in step && step.unexecuted === true)) {
        if (text.trim()) work.push({ kind: 'note', content: text });
        text = '';
      }
      work.push({ kind: 'tool', index: item.index, step });
    }
    afterTool = item.index + 1;
  }
  text += message.content.slice(consumed);
  flush();
  return parts;
}
