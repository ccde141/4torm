import { useId, useState } from 'react';
import { ActionButton, FoldBody } from '../../../components/common/ControlPrimitives';
import { GlassOptionPicker } from '../../../components/common/GlassOptionPicker';
import { useLocale } from '../../../i18n/LocaleContext';
import type { MessageKey } from '../../../i18n/locale';
import type { JoinBehavior } from './room-invite';
import './create-room-panel.css';

type RoomMode = 'build' | 'plan';
interface SeatLite { id: string; title: string; }

const BEHAVIOR_KEY: Record<JoinBehavior, MessageKey> = {
  summary: 'cyclone.room.behaviorSummaryLong',
  intro: 'cyclone.room.behaviorIntro',
  none: 'cyclone.room.behaviorNone',
};

export default function CreateRoomPanel({ seats, initialSeatIds = [], onCreate, onCancel }: {
  seats: SeatLite[];
  initialSeatIds?: string[];
  onCreate: (cfg: {
    title: string; topic: string; mode: RoomMode;
    participantSeatIds: string[];
    intros: Array<{ seatId: string; behavior: JoinBehavior }>;
  }) => Promise<void>;
  onCancel: () => void;
}) {
  const { t } = useLocale();
  const formId = useId();
  const [title, setTitle] = useState(() => t('cyclone.room.defaultTitle'));
  const [topic, setTopic] = useState(() => t('cyclone.room.defaultTopic'));
  const [mode, setMode] = useState<RoomMode>('build');
  const [picked, setPicked] = useState<Record<string, JoinBehavior>>(() => Object.fromEntries(
    initialSeatIds.filter(id => seats.some(seat => seat.id === id)).map(id => [id, 'summary']),
  ));
  const [creating, setCreating] = useState(false);

  const pickedIds = Object.keys(picked);
  const behaviorOptions = (Object.keys(BEHAVIOR_KEY) as JoinBehavior[]).map(value => ({ value, label: t(BEHAVIOR_KEY[value]) }));

  function toggleSeat(id: string) {
    setPicked(p => {
      const next = { ...p };
      if (Object.hasOwn(next, id)) delete next[id];
      else next[id] = 'summary';
      return next;
    });
  }

  async function submit() {
    if (creating) return;
    setCreating(true);
    try {
      await onCreate({
        title: title.trim() || t('cyclone.room.defaultTitle'),
        topic: topic.trim() || t('cyclone.room.defaultTopic'),
        mode,
        participantSeatIds: pickedIds,
        intros: pickedIds.map(id => ({ seatId: id, behavior: picked[id] })),
      });
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="cyclone__seat-editor-scroll cyclone-room-create-scroll">
      <form className="cyclone__seat-editor cyclone-room-create glass-panel-backing" aria-labelledby={`${formId}-heading`}
        aria-busy={creating} onSubmit={event => { event.preventDefault(); void submit(); }}>
        <h2 id={`${formId}-heading`} className="cyclone__seat-editor-title">{t('cyclone.room.createTitle')}</h2>

        <section className="cyclone-room-create__section" aria-labelledby={`${formId}-details`}>
          <h3 id={`${formId}-details`}>{t('cyclone.settings.info')}</h3>
          <div className="cyclone-room-create__fields">
            <label>
              <span className="cyclone__seat-editor-label">{t('cyclone.room.name')}</span>
              <input value={title} onChange={event => setTitle(event.target.value)} disabled={creating}
                className="cyclone__seat-editor-field" />
            </label>
            <label>
              <span className="cyclone__seat-editor-label">{t('cyclone.room.topic')}</span>
              <input value={topic} onChange={event => setTopic(event.target.value)} disabled={creating}
                className="cyclone__seat-editor-field" />
            </label>
          </div>
          <fieldset className="cyclone-room-create__modes" disabled={creating}>
            <legend className="cyclone__seat-editor-label">{t('cyclone.room.mode')}</legend>
            {(['build', 'plan'] as const).map(m => (
              <label key={m} className="cyclone-room-create__mode" data-selected={mode === m || undefined}>
                <input type="radio" name={`${formId}-mode`} value={m} checked={mode === m} onChange={() => setMode(m)} />
                <span>{t(m === 'build' ? 'cyclone.room.modeBuild' : 'cyclone.room.modePlan')}</span>
              </label>
            ))}
          </fieldset>
        </section>

        <section className="cyclone-room-create__section" aria-labelledby={`${formId}-roster`}>
          <div className="cyclone-room-create__section-header">
            <h3 id={`${formId}-roster`}>{t('cyclone.room.initialSeats')}</h3>
            {seats.length > 0 && <span className="cyclone-room-create__count" aria-live="polite">
              {t('cyclone.room.selectedSeats', { count: pickedIds.length, total: seats.length })}
            </span>}
          </div>
          {seats.length === 0 ? <p className="cyclone-room-create__empty">{t('cyclone.room.noSeats')}</p> : (
            <ul className="cyclone-room-create__roster">
              {seats.map(seat => {
                const selected = Object.hasOwn(picked, seat.id);
                return <li key={seat.id} className="cyclone-room-create__seat" data-selected={selected || undefined}>
                  <label className="cyclone-room-create__seat-toggle">
                    <input type="checkbox" checked={selected} onChange={() => toggleSeat(seat.id)} disabled={creating} />
                    <span>{seat.title}</span>
                  </label>
                  <FoldBody id={`${formId}-behavior-${seat.id}`} open={selected}>
                    <div className="cyclone-room-create__seat-behavior">
                      <GlassOptionPicker label={t('cyclone.room.seatBehavior', { seat: seat.title })}
                        value={picked[seat.id] ?? 'summary'} options={behaviorOptions} disabled={creating}
                        onChange={behavior => setPicked(current => ({ ...current, [seat.id]: behavior }))} />
                    </div>
                  </FoldBody>
                </li>;
              })}
            </ul>
          )}
        </section>

        <div className="cyclone__seat-editor-actions">
          <ActionButton type="submit" variant="portal" disabled={creating}>
            {t(creating ? 'cyclone.room.creating' : 'cyclone.room.createAndEnter')}
          </ActionButton>
          <ActionButton onClick={onCancel} disabled={creating}>{t('common.cancel')}</ActionButton>
        </div>
      </form>
    </div>
  );
}
