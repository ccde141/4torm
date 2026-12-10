import { useRef, useState } from 'react';
import { ActionButton, FilterPill } from '../../../components/common/ControlPrimitives';
import { useLocale } from '../../../i18n/LocaleContext';
import type { Agent } from '../../../types';
import type { ConvectionPlanInput } from './convection-control-client';
import { ConvectionPopover } from './ConvectionPopover';
import { ConvectionSeatTrack } from './ConvectionSeatTrack';

export interface PlanActions {
  ids: string[];
  agents: Agent[];
  blocked: boolean;
  configurationPending?: boolean;
  onMove(from: number, to: number): boolean | void | Promise<boolean | void>;
  onStart(plan: ConvectionPlanInput): void;
}

export function ConvectionPlanPopover({ ids, agents, blocked, configurationPending, onMove, onStart, open, onOpenChange }:
  PlanActions & { open: boolean; onOpenChange(value: boolean): void }) {
  const { t } = useLocale();
  const [mode, setMode] = useState<ConvectionPlanInput['mode']>('round');
  const [rounds, setRounds] = useState(2);
  const [selected, setSelected] = useState('');
  const speaker = ids.includes(selected) ? selected : ids[0];
  const [saving, setSaving] = useState(false);
  const [moveFailed, setMoveFailed] = useState(false);
  const moving = useRef(false);
  const move = async (from: number, to: number) => {
    if (moving.current || configurationPending) return;
    moving.current = true;
    setSaving(true);
    setMoveFailed(false);
    try { setMoveFailed(await onMove(from, to) === false); }
    catch { setMoveFailed(true); }
    finally { moving.current = false; setSaving(false); }
  };
  const total = ids.length * rounds;
  const lastSpeaker = mode === 'single' ? speaker : ids.at(-1);
  const lastName = agents.find(agent => agent.id === lastSpeaker)?.name ?? lastSpeaker;
  const handoff = lastName && (mode === 'multi' ? t('convection.plan.multiHandoff', { rounds, agent: lastName })
    : t('convection.plan.handoff', { agent: lastName }));
  // Fit up to six readable seats per row, within the actual conversation column.
  const preferredWidth = Math.max(32, Math.min(ids.length, 6) * 11 + 2);
  return <ConvectionPopover above open={open && !blocked} onOpenChange={value => {
    if (value) setMoveFailed(false);
    onOpenChange(value);
  }} disabled={blocked}
    label={t('convection.plan.arrange')} preferredWidth={`${preferredWidth}rem`}>
    <div className="conv-plan__modes">
      {(['single', 'round', 'multi'] as const).map(option =>
        <FilterPill key={option} active={mode === option} onClick={() => setMode(option)}>
          {t(`convection.plan.${option}`)}
        </FilterPill>)}
      {mode === 'multi' && <label>{t('convection.plan.roundCount')}
        <select value={rounds} onChange={e => setRounds(Number(e.target.value))}>
          {[2, 3, 4, 5].map(n => <option key={n}>{n}</option>)}
        </select></label>}
    </div>
    <div className="conv-plan__body">
      <h3>{t(mode === 'single' ? 'convection.plan.chooseSpeaker' : 'convection.page.speakerOrder')}</h3>
      <ConvectionSeatTrack seats={ids.map(agentId => ({ agentId }))} agents={agents}
        disabled={saving || blocked || configurationPending}
        onMove={mode === 'single' ? undefined : move} selected={mode === 'single' ? speaker : undefined}
        onSelect={mode === 'single' ? setSelected : undefined} />
      {handoff && <p className="conv-plan__handoff" role="status">
        <span aria-hidden="true">↳</span>
        <span key={handoff}>{handoff}</span>
      </p>}
      {moveFailed && <p role="alert">{t('convection.page.reorderFailed')}</p>}
    </div>
    <footer className="conv-plan__footer">
      <span aria-live="polite">{mode === 'single' ? t('convection.plan.singleCount', { count: speaker ? 1 : 0 })
        : mode === 'round' ? t('convection.plan.oneCount', { count: ids.length })
        : t('convection.plan.multiCount', { rounds, count: total })}</span>
      <ActionButton variant="portal" compact disabled={!ids.length || saving || blocked || configurationPending} onClick={() => {
        if (moving.current) return;
        onOpenChange(false);
        onStart(mode === 'single' ? { mode, speakerIds: [speaker] } : mode === 'multi' ? { mode, rounds } : { mode });
      }}>{t(mode === 'round' ? 'convection.plan.startRound' : 'convection.plan.start')}</ActionButton>
    </footer>
  </ConvectionPopover>;
}
