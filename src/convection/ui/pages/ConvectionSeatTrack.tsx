import { Component, createRef, useState, type ReactNode } from 'react';
import AgentAvatar from '../../../components/agents/AgentAvatar';
import { useLocale } from '../../../i18n/LocaleContext';
import type { Agent } from '../../../types';
type Seat = { agentId: string };
interface Props {
  seats: readonly Seat[];
  agents: Agent[];
  selected?: string;
  disabled?: boolean;
  onSelect?(id: string): void;
  onMove?(from: number, to: number): void;
  onRemove?(id: string): void;
}

interface ListProps { seats: readonly Seat[]; label: string; children: ReactNode }
type Positions = Map<Element, { x: number; y: number }>;
const moveAnimation = 'conv-seat-reorder';

function seatPositions(list: HTMLOListElement): Positions {
  const origin = list.getBoundingClientRect();
  return new Map(Array.from(list.children, seat => {
    const rect = seat.getBoundingClientRect();
    return [seat, { x: rect.left - origin.left, y: rect.top - origin.top }];
  }));
}

// Read the visible cards immediately before React moves them, including any unfinished previous move.
class SeatGrid extends Component<ListProps, object, Positions | null> {
  private list = createRef<HTMLOListElement>();

  getSnapshotBeforeUpdate(previous: ListProps) {
    const list = this.list.current;
    const seats = this.props.seats;
    if (seats.length === previous.seats.length && seats.every((seat, i) => seat.agentId === previous.seats[i].agentId)) return null;
    if (!list?.animate || !list.getClientRects().length || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return null;
    return seatPositions(list);
  }

  componentDidUpdate(_previous: ListProps, _state: object, before: Positions | null) {
    const list = this.list.current;
    if (!before || !list) return;
    for (const seat of list.children) {
      for (const animation of seat.getAnimations()) {
        if (animation.id === moveAnimation) animation.cancel();
      }
    }
    for (const [seat, end] of seatPositions(list)) {
      const start = before.get(seat);
      if (!start) {
        seat.animate([{ opacity: .55, translate: '0 5px' }, { opacity: 1, translate: '0 0' }], {
          id: moveAnimation, duration: 200, easing: 'ease-out',
        });
        continue;
      }
      const x = start.x - end.x;
      const y = start.y - end.y;
      if (Math.abs(x) + Math.abs(y) < 1) continue;
      seat.animate([{ translate: `${x}px ${y}px` }, { translate: '0 0' }], {
        id: moveAnimation, duration: 240, easing: 'cubic-bezier(.22, 1, .36, 1)',
      });
    }
  }

  render() {
    return <ol ref={this.list} className="conv-seats conv-seats--plan" aria-label={this.props.label}>
      {this.props.children}
    </ol>;
  }
}

export function ConvectionSeatTrack({ seats, agents, selected, disabled, onSelect, onMove, onRemove }: Props) {
  const { t } = useLocale();
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const endDrag = () => { setDragging(null); setDropTarget(null); };
  const members = seats.map(({ agentId }, index) => {
    const agent = agents.find(item => item.id === agentId);
    const name = agent?.name ?? agentId;
    const canMoveEarlier = !disabled && index > 0;
    const canMoveLater = !disabled && index < seats.length - 1;
    const bubble = <><AgentAvatar agent={agent} className="conv-seats__avatar" fallback={name.slice(0, 2)} />
      <span className="conv-seats__name" title={name}>{name}</span></>;
    return <li key={agentId} className="conv-seats__seat" data-agent-id={agentId}
      data-dragging={dragging === agentId || undefined} data-drop-target={dropTarget === agentId || undefined}
      data-selected={selected === agentId || undefined}
      draggable={!!onMove && !disabled} onDragStart={event => {
        if (!onMove || disabled) return;
        setDragging(agentId);
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', agentId);
      }} onDragEnd={endDrag} onDragOver={event => {
        if (!onMove || disabled || dragging === null) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        setDropTarget(dragging === agentId ? null : agentId);
      }} onDragLeave={event => {
        if (dropTarget === agentId && !(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) {
          setDropTarget(null);
        }
      }} onDrop={event => {
        if (!onMove || disabled || dragging === null) return;
        event.preventDefault();
        const from = seats.findIndex(seat => seat.agentId === dragging);
        endDrag();
        if (from >= 0 && from !== index) onMove(from, index);
      }}>
      <span className="conv-seats__number" aria-hidden="true">{index + 1}</span>
      {onSelect
        ? <button type="button" className="conv-seats__member" aria-label={name} aria-pressed={selected === agentId}
            disabled={disabled} onClick={() => onSelect(agentId)}>{bubble}</button>
        : <div className="conv-seats__member">{bubble}</div>}
      {onMove && <div className="conv-seats__moves">
        <button type="button" aria-disabled={!canMoveEarlier} tabIndex={canMoveEarlier ? 0 : -1}
          onClick={() => canMoveEarlier && onMove(index, index - 1)}
          aria-label={t('convection.page.speakerEarlier', { agent: name })}>←</button>
        <button type="button" aria-disabled={!canMoveLater} tabIndex={canMoveLater ? 0 : -1}
          onClick={() => canMoveLater && onMove(index, index + 1)}
          aria-label={t('convection.page.speakerLater', { agent: name })}>→</button>
        {onRemove && <button type="button" className="conv-seats__remove" aria-disabled={!!disabled || seats.length < 2}
          tabIndex={disabled || seats.length < 2 ? -1 : 0}
          title={seats.length < 2 ? t('convection.overview.keepMember') : t('convection.page.speakerRemove', { agent: name })}
          aria-label={t('convection.page.speakerRemove', { agent: name })}
          onClick={() => !disabled && seats.length > 1 && onRemove(agentId)}>×</button>}
      </div>}
    </li>;
  });
  return <SeatGrid seats={seats} label={t('convection.page.speakerOrder')}>{members}</SeatGrid>;
}
