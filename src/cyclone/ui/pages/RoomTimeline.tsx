import DispatchCard from './DispatchCard';
import RoomFeedRow from './RoomFeedRow';
import { buildDispatchTimeline, type CycloneDispatch } from './dispatch-timeline';
import type { DispatchAction } from './useWorkshopDispatches';
import type { FeedMsg } from './room-stream-events';
import type { ToolMediaScope } from '../../../engine/tool-media';

interface TimelineEntry {
  key: string;
  turnId?: string;
  message: FeedMsg;
  index: number;
  prefix: 'h' | 'r';
}

export default function RoomTimeline({ history, roundFeed, dispatches, highlightedId,
  editingMessageIndex, editMessageContent, onEditContent, onStartEdit, onSaveEdit,
  onCancelEdit, onDelete, onDispatchAction, onOpenSeat, mediaScope }: {
  history: FeedMsg[]; roundFeed: FeedMsg[] | null; dispatches: CycloneDispatch[];
  highlightedId: string | null; editingMessageIndex: number | null; editMessageContent: string;
  onEditContent: (value: string) => void; onStartEdit: (message: FeedMsg) => void;
  onSaveEdit: () => void; onCancelEdit: () => void; onDelete: (message: FeedMsg) => void;
  onDispatchAction: (id: string, action: DispatchAction) => Promise<void>;
  onOpenSeat: (seatId: string) => void;
  mediaScope?: ToolMediaScope;
}) {
  const liveTurns = new Set((roundFeed ?? []).flatMap(message => message.turnId ? [message.turnId] : []));
  // The saved human input has no turn ID. The acceptance event carries its canonical timestamp.
  const input = roundFeed?.find(message => message.isHuman);
  const storedInput = input?.timestamp === undefined ? undefined : history.findLast(message =>
    message.isHuman && message.timestamp === input.timestamp && message.content === input.content);
  const messages: TimelineEntry[] = [
    ...history.filter(message => message !== storedInput && (!message.turnId || !liveTurns.has(message.turnId)))
      .map((message, index) => ({ key: message.key, turnId: message.turnId, message, index, prefix: 'h' as const })),
    ...(roundFeed || []).map((message, index) => ({ key: message.key, turnId: message.turnId, message, index, prefix: 'r' as const })),
  ];
  const linkedDispatches = new Set(messages.flatMap(item => (
    item.message.segments?.flatMap(segment => segment.kind === 'dispatch' ? [segment.dispatchId] : []) ?? []
  )));
  const timeline = buildDispatchTimeline(
    messages, dispatches.filter(item => !linkedDispatches.has(item.id)),
  );

  return timeline.map(item => {
    if (item.kind === 'dispatch') {
      return <DispatchCard key={`dispatch-${item.dispatch.id}`} item={item.dispatch}
        highlighted={highlightedId === item.dispatch.id}
        onAction={action => onDispatchAction(item.dispatch.id, action)}
        onOpenSeat={() => onOpenSeat(item.dispatch.targetSeatId)} />;
    }
    const { message, index, prefix } = item.message;
    return <RoomFeedRow key={message.turnId ?? `${prefix}-${message.key}`} m={message} idx={index} prefix={prefix}
      editing={prefix === 'h' && editingMessageIndex === message.sourceIndex}
      editContent={editMessageContent} onEditContent={onEditContent}
      onStartEdit={() => onStartEdit(message)} onSaveEdit={onSaveEdit}
      onCancelEdit={onCancelEdit} onDelete={() => onDelete(message)}
      dispatches={dispatches} highlightedId={highlightedId}
      onDispatchAction={onDispatchAction} onOpenSeat={onOpenSeat} mediaScope={mediaScope} />;
  });
}
