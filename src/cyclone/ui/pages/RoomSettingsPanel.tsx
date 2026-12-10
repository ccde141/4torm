import { backendFetch } from '../../../lib/backend-client';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ActionButton, FilterPill, IconTrigger } from '../../../components/common/ControlPrimitives';
import { useConfirm } from '../../../components/common/ConfirmDialog';
import { GlassOptionPicker } from '../../../components/common/GlassOptionPicker';
import { inviteSeatToRoom, type JoinBehavior } from './room-invite';
import type { RoomData } from './room-messages';
import { roomSeatName } from './room-seat-name';
import '../../../styles/components/cyclone-room-settings.css';
import { useLocale } from '../../../i18n/LocaleContext';
import type { MessageKey } from '../../../i18n/locale';
import {
  joinCycloneRoom,
  leaveCycloneRoom,
  renameCycloneRoom,
  reorderCycloneRoom,
  setCycloneRoomMode,
  setCycloneRoomTopic,
} from './cyclone-control-client';

interface SeatLite { id: string; title: string; }

const BEHAVIOR_KEY: Record<JoinBehavior, MessageKey> = {
  summary: 'cyclone.room.behaviorSummary',
  intro: 'cyclone.room.behaviorIntro',
  none: 'cyclone.room.behaviorNone',
};

export default function RoomSettingsPanel({
  room, seats, workshopId, roomId, roomUrl, locked, active = true, onChanged,
}: {
  room: RoomData;
  seats: SeatLite[];
  workshopId: string;
  roomId: string;
  roomUrl: string;
  locked: boolean;
  active?: boolean;
  onChanged: () => Promise<void>;
}) {
  const { t } = useLocale();
  const confirm = useConfirm();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(room.title);
  const [topic, setTopic] = useState(room.topic);
  const [seatId, setSeatId] = useState('');
  const [behavior, setBehavior] = useState<JoinBehavior>('summary');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setTitle(room.title);
    setTopic(room.topic);
  }, [room.id, room.title, room.topic]);

  useLayoutEffect(() => { if (!active) panel.current?.hidePopover(); }, [active]);
  useLayoutEffect(() => {
    const anchor = trigger.current;
    const popup = panel.current;
    if (!open || !active || !anchor || !popup) return;
    const position = () => positionSettings(popup, anchor);
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && event.target.contains(anchor)) position();
    };
    const observer = new ResizeObserver(position);
    observer.observe(anchor);
    const roomPane = anchor.closest('.cyclone-room');
    if (roomPane) observer.observe(roomPane);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [active, open]);

  const participantSet = new Set(room.participantSeatIds);
  const candidates = seats.filter(seat => !participantSet.has(seat.id));
  const inviteId = candidates.some(seat => seat.id === seatId) ? seatId : '';
  const seatName = (id: string) => roomSeatName(id, seats, room.publicMessages, t('cyclone.settings.deletedSeat'));
  const writeLocked = locked || busy;

  async function mutate(action: () => Promise<unknown>, fallback: string): Promise<boolean> {
    if (writeLocked) return false;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      await onChanged();
      return true;
    } catch (cause) {
      setError(`${fallback}: ${(cause as Error).message}`);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function saveTitle() {
    const next = title.trim();
    if (!next || next === room.title) return;
    if (await mutate(
      () => renameCycloneRoom(workshopId, roomId, next),
      t('cyclone.settings.saveNameFailed'),
    )) setNotice(t('cyclone.settings.nameSaved'));
  }

  async function saveTopic() {
    const next = topic.trim();
    if (!next || next === room.topic) return;
    if (await mutate(
      () => setCycloneRoomTopic(workshopId, roomId, next),
      t('cyclone.settings.saveTopicFailed'),
    )) setNotice(t('cyclone.settings.topicSaved'));
  }

  async function moveSeat(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= room.participantSeatIds.length) return;
    const seatIds = [...room.participantSeatIds];
    [seatIds[index], seatIds[target]] = [seatIds[target], seatIds[index]];
    await mutate(
      () => reorderCycloneRoom(workshopId, roomId, seatIds),
      t('cyclone.settings.reorderFailed'),
    );
  }

  async function leaveSeat(id: string) {
    const title = seatName(id);
    // The shared confirmation is rendered outside the top layer.
    const popup = panel.current;
    if (popup) {
      popup.dataset.confirming = '';
      popup.hidePopover();
    }
    const approved = await confirm({
      title: t('cyclone.settings.leaveTitle', { seat: title }),
      message: t('cyclone.settings.leaveMessage'),
      confirmText: t('cyclone.settings.leave'), danger: true,
    });
    if (approved) await mutate(
      () => leaveCycloneRoom(workshopId, roomId, id),
      t('cyclone.settings.leaveFailed'),
    );
    const anchor = trigger.current;
    if (popup && popup === panel.current) {
      delete popup.dataset.confirming;
      if (anchor?.getClientRects().length) {
        positionSettings(popup, anchor);
        anchor.focus({ preventScroll: true });
        popup.showPopover({ source: anchor });
      }
    }
  }

  async function inviteSeat() {
    if (!inviteId || writeLocked) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await inviteSeatToRoom({
        join: () => joinCycloneRoom(workshopId, roomId, inviteId),
        fetcher: backendFetch, introUrl: `${roomUrl}/intro`, seatId: inviteId, behavior, messages: {
        joinFailed: t('cyclone.roomInvite.joinFailed'),
        introFailed: t('cyclone.roomInvite.introFailed'),
        missingStream: t('cyclone.roomInvite.missingStream'),
        disconnected: t('cyclone.roomInvite.disconnected'),
      } });
      await onChanged();
      setSeatId('');
      if (result.introError) setError(t('cyclone.settings.introFailed', { error: result.introError }));
      else setNotice(t('cyclone.settings.joined'));
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button ref={trigger} type="button" className="cyclone-settings-trigger work-surface work-control"
        popoverTarget={id} aria-haspopup="dialog" aria-controls={id} aria-expanded={open}
        onClick={event => { if (panel.current && !panel.current.matches(':popover-open')) positionSettings(panel.current, event.currentTarget); }}>
        <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor"
          strokeWidth="1.4" strokeLinecap="round"><path d="M3 5h14M3 10h14M3 15h14M7 3v4m6 1v4m-5 1v4" /></svg>
        {t('cyclone.settings.title')}
        {locked && <span className="cyclone-settings-trigger__lock">{t('cyclone.settings.running')}</span>}
      </button>
      <aside ref={panel} id={id} popover="auto" role="dialog" className="cyclone-settings-panel"
        aria-labelledby={`${id}-title`} onToggle={event => {
          if (event.target !== event.currentTarget) return;
          const visible = event.newState === 'open';
          setOpen(visible);
          if (visible) close.current?.focus({ preventScroll: true });
        }}>
        <div className="cyclone-settings-panel__body">
          <header className="cyclone-settings-panel__header">
            <h2 id={`${id}-title`}>{t('cyclone.settings.title')}</h2>
            <IconTrigger ref={close} className="cyclone-settings-panel__close" popoverTarget={id} popoverTargetAction="hide"
              aria-label={t('cyclone.settings.close')}><svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"
                fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="m5 5 10 10M15 5 5 15" /></svg></IconTrigger>
          </header>

          {locked && <p className="cyclone-settings-lock">{t('cyclone.settings.locked')}</p>}
          {error && <p className="cyclone-settings-feedback is-error" role="alert">{error}</p>}
          {notice && <p className="cyclone-settings-feedback" role="status">{notice}</p>}

          <section className="cyclone-settings-section">
            <h3>{t('cyclone.settings.info')}</h3>
            <div className="cyclone-settings-fields">
              <form className="cyclone-settings-field" onSubmit={event => { event.preventDefault(); void saveTitle(); }}>
                <label htmlFor={`${id}-name`}>{t('cyclone.settings.name')}</label>
                <div><input id={`${id}-name`} value={title} onChange={event => setTitle(event.target.value)} disabled={locked || busy} />
                  <ActionButton type="submit" compact disabled={writeLocked || !title.trim() || title.trim() === room.title}>
                    {t('common.save')}
                  </ActionButton></div>
              </form>
              <form className="cyclone-settings-field" onSubmit={event => { event.preventDefault(); void saveTopic(); }}>
                <label htmlFor={`${id}-topic`}>{t('cyclone.settings.topic')}</label>
                <div><input id={`${id}-topic`} value={topic} onChange={event => setTopic(event.target.value)} disabled={writeLocked} />
                  <ActionButton type="submit" compact disabled={writeLocked || !topic.trim() || topic.trim() === room.topic}>
                    {t('common.save')}
                  </ActionButton></div>
              </form>
            </div>
            <div className="cyclone-settings-mode" role="group" aria-label={t('cyclone.settings.mode')}>
              {(['build', 'plan'] as const).map(mode => <FilterPill key={mode} active={room.mode === mode} disabled={writeLocked}
                onClick={() => { if (room.mode !== mode) void mutate(
                  () => setCycloneRoomMode(workshopId, roomId, mode), t('cyclone.settings.modeFailed')); }}>
                <strong>{mode}</strong><span>{t(mode === 'build' ? 'cyclone.settings.build' : 'cyclone.settings.plan')}</span>
              </FilterPill>)}
            </div>
          </section>

          <section className="cyclone-settings-section">
            <div className="cyclone-settings-section__heading">
              <h3>{t('cyclone.settings.roster')}</h3>
              <span>{t('cyclone.org.seatCount', { count: room.participantSeatIds.length })}</span>
            </div>
            {room.participantSeatIds.length ? <ol className="cyclone-settings-roster">
              {room.participantSeatIds.map((seat, index) => <li className="cyclone-settings-seat" key={seat}>
                <span className="cyclone-settings-seat__order" aria-hidden="true">{index + 1}</span>
                <strong title={seatName(seat)}>{seatName(seat)}</strong>
                <div className="cyclone-settings-seat__actions">
                  <ActionButton compact disabled={writeLocked || index === 0}
                    onClick={() => void moveSeat(index, -1)} aria-label={t('cyclone.settings.moveUp')}>↑</ActionButton>
                  <ActionButton compact disabled={writeLocked || index === room.participantSeatIds.length - 1}
                    onClick={() => void moveSeat(index, 1)} aria-label={t('cyclone.settings.moveDown')}>↓</ActionButton>
                  <ActionButton compact variant="danger" disabled={writeLocked} onClick={() => void leaveSeat(seat)}>
                    {t('cyclone.settings.leave')}
                  </ActionButton>
                </div>
              </li>)}
            </ol> : <p className="cyclone-settings-empty">{t('cyclone.settings.emptyRoster')}</p>}
          </section>

          <section className="cyclone-settings-section">
            <h3>{t('cyclone.settings.invite')}</h3>
            {candidates.length ? <div className="cyclone-settings-invite">
              <GlassOptionPicker label={t('cyclone.settings.selectSeat')} value={inviteId} disabled={writeLocked}
                options={[{ value: '', label: t('cyclone.settings.selectSeat'), disabled: true },
                  ...candidates.map(seat => ({ value: seat.id, label: seat.title }))]} onChange={setSeatId} />
              <GlassOptionPicker<JoinBehavior> label={t('cyclone.settings.inviteBehavior')} value={behavior} disabled={writeLocked}
                options={(Object.keys(BEHAVIOR_KEY) as JoinBehavior[]).map(value => ({ value, label: t(BEHAVIOR_KEY[value]) }))}
                onChange={setBehavior} />
              <ActionButton variant="portal" compact className="cyclone-settings-invite__submit" disabled={writeLocked || !inviteId}
                onClick={() => void inviteSeat()}>{busy ? t('cyclone.settings.processing') : t('cyclone.settings.inviteSubmit')}</ActionButton>
            </div> : <p className="cyclone-settings-empty">{t('cyclone.settings.allPresent')}</p>}
          </section>
        </div>
      </aside>
    </>
  );
}

function positionSettings(popup: HTMLElement, anchor: HTMLButtonElement) {
  const rect = anchor.getBoundingClientRect();
  const room = anchor.closest('.cyclone-room')?.getBoundingClientRect();
  const gutter = 12;
  const gap = 8;
  const roomLeft = Math.max(gutter, room?.left ?? gutter);
  const roomRight = Math.min(window.innerWidth - gutter, room?.right ?? window.innerWidth);
  const fitsRoom = roomRight - roomLeft >= 280;
  const left = fitsRoom ? roomLeft : gutter;
  const right = fitsRoom ? roomRight : window.innerWidth - gutter;
  const width = Math.min(480, right - left);
  const lower = Math.min(window.innerHeight - gutter, room?.bottom ?? window.innerHeight);
  const below = lower - rect.bottom - gap;
  const above = rect.top - gutter - gap;
  const raise = below < 200 && above > below;
  popup.style.width = `${width}px`;
  popup.style.left = `${Math.max(left, Math.min(rect.right, right) - width)}px`;
  popup.style.top = raise ? 'auto' : `${rect.bottom + gap}px`;
  popup.style.bottom = raise ? `${window.innerHeight - rect.top + gap}px` : 'auto';
  popup.style.maxHeight = `${Math.max(0, raise ? above : below)}px`;
  popup.dataset.above = String(raise);
}
