import type { CycloneReplySegment } from './cyclone-reply-sequence';
import type { DisplayBlock, DisplayMessage } from './messageDisplay';

export type SeatWorkBlock = Exclude<DisplayBlock, { kind: 'ask' }>;

export interface SeatTurn {
  id: string;
  messages: DisplayMessage[];
  workSegments: (Omit<CycloneReplySegment, 'blocks'> & { blocks: SeatWorkBlock[] })[];
  finalContent: string;
  questions?: Extract<DisplayBlock, { kind: 'ask' }>[];
  reasoning?: string;
  /** 只有最终可见回答拥有顶层操作；工具轮不能产生悬空的编辑、删除按钮。 */
  actionMessage?: DisplayMessage;
}

export type SeatTimelineItem =
  | { kind: 'message'; message: DisplayMessage }
  | { kind: 'turn'; turn: SeatTurn };

/**
 * 服务端保存的是 LLM 协议记录，一次人类请求会产生多条 assistant/tool 消息；
 * 界面需要的是稳定工作回合。这里仅建立显示投影，不改变协议记录或原始索引。
 */
export function projectSeatTimeline(history: DisplayMessage[]): SeatTimelineItem[] {
  const timeline: SeatTimelineItem[] = [];
  let pending: DisplayMessage[] = [];
  let precedingInput: DisplayMessage | undefined;
  let precedingQuestionId: string | undefined;
  const flush = () => {
    if (!pending.length) return;
    timeline.push({ kind: 'turn', turn: createStoredSeatTurn(pending, seatReplyId(precedingInput, precedingQuestionId)) });
    pending = [];
  };

  for (const message of history) {
    if (message.role === 'assistant') {
      pending.push(message);
      if (hasSeatQuestion(message)) {
        flush();
        precedingQuestionId = message.id;
      }
      continue;
    }
    flush();
    timeline.push({ kind: 'message', message });
    precedingInput = message;
    precedingQuestionId = undefined;
  }
  flush();
  return timeline;
}

export function createLiveSeatTurn(
  segments: CycloneReplySegment[],
  reasoning?: string,
): SeatTurn {
  return createSeatTurn('live-seat-turn', [], segments, reasoning);
}

// A persisted user message and its optimistic counterpart share the accepted input ID.
export function seatReplyId(input?: DisplayMessage, precedingQuestionId?: string): string {
  return 'reply/' + (input?.inputMessageId ?? input?.id ?? 'initial')
    + (precedingQuestionId ? `/after/${precedingQuestionId}` : '');
}

export function hasSeatQuestion(message: DisplayMessage): boolean {
  return !!message.blocks?.some(block => block.kind === 'ask');
}

function createStoredSeatTurn(messages: DisplayMessage[], id: string): SeatTurn {
  const segments = messages.flatMap(message => messageSegments(message));
  const reasoning = messages.map(message => message.reasoning?.trim()).filter(Boolean).join('\n\n');
  return createSeatTurn(
    id,
    messages,
    segments,
    reasoning || undefined,
  );
}

function createSeatTurn(
  id: string,
  messages: DisplayMessage[],
  sourceSegments: CycloneReplySegment[],
  reasoning?: string,
): SeatTurn {
  const questions: NonNullable<SeatTurn['questions']> = [];
  const workSegments: SeatTurn['workSegments'] = [];
  let answer: string[] = [];
  for (const segment of sourceSegments) {
    if (segment.content) answer.push(segment.content);
    let closesReply = !!segment.compaction;
    const blocks = segment.blocks.filter((block): block is SeatWorkBlock => {
      if (block.kind === 'ask') {
        questions.push(block);
        return false;
      }
      // A native batch may contain cancelled calls after the question that suspended it.
      if (!questions.length) closesReply = true;
      return true;
    });
    if (closesReply) {
      workSegments.push(...answer.map(content => ({ content, blocks: [] })));
      answer = [];
    }
    if (blocks.length || segment.compaction) workSegments.push({ content: '', blocks,
      ...(segment.compaction ? { compaction: segment.compaction } : {}) });
  }
  const finalContent = answer.join('\n\n');
  const visibleMessage = answer.length === 1 ? messages.findLast(message => message.content === finalContent) : undefined;
  // Deleting an assistant protocol record would also delete the tool call it owns.
  const actionMessage = visibleMessage?.sourceIndex !== undefined && !visibleMessage.blocks?.length ? visibleMessage : undefined;
  return { id, messages, workSegments, finalContent, questions: questions.length ? questions : undefined, reasoning, actionMessage };
}

function messageSegments(message: DisplayMessage): CycloneReplySegment[] {
  return [{ content: message.content, blocks: message.blocks ?? [] }];
}
