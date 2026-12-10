/**
 * 气旋工位配置面板（创建 + 编辑共用）
 *
 * 字段：绑定 agent、工位名、角色提示词、覆盖开关、职责名片（可 AI 生成）。
 * 编辑模式由工位设置按钮打开。
 */

import { useId, useState } from 'react';
import type { Agent } from '../../../types';
import { useLocale } from '../../../i18n/LocaleContext';
import { generateCycloneSeatDuty } from './cyclone-control-client';

export interface SeatDraft {
  agentId: string;
  title: string;
  rolePrompt: string;
  duty: string;
  overrideAgentRole: boolean;
}

export default function SeatPanel({ mode, agents, initial, onSubmit, onCancel }: {
  mode: 'create' | 'edit';
  agents: Agent[];
  initial?: Partial<SeatDraft>;
  onSubmit: (draft: SeatDraft) => Promise<void>;
  onCancel: () => void;
}) {
  const { t } = useLocale();
  const id = useId();
  const [agentId, setAgentId] = useState(initial?.agentId || agents[0]?.id || '');
  const [title, setTitle] = useState(initial?.title || '');
  const [rolePrompt, setRolePrompt] = useState(initial?.rolePrompt || '');
  const [duty, setDuty] = useState(initial?.duty || '');
  const [override, setOverride] = useState(initial?.overrideAgentRole || false);
  const [busy, setBusy] = useState(false);
  const [genning, setGenning] = useState(false);

  async function genDuty() {
    if (!agentId || genning) return;
    setGenning(true);
    try {
      const d = await generateCycloneSeatDuty(
        agentId, title.trim() || t('cyclone.seat.fallbackTitle'), rolePrompt,
      );
      if (d.duty) setDuty(d.duty);
    } catch (error) {
      alert(`${t('cyclone.seat.generateFailed', { status: '' })}: ${(error as Error).message}`);
    } finally {
      setGenning(false);
    }
  }

  async function submit() {
    if (busy || !agentId || !title.trim()) return;
    setBusy(true);
    try {
      await onSubmit({ agentId, title: title.trim(), rolePrompt, duty: duty.trim(), overrideAgentRole: override });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="cyclone__seat-editor-scroll">
      <section className="cyclone__seat-editor glass-panel-backing" aria-labelledby="cyclone-seat-editor-title">
      <h2 id="cyclone-seat-editor-title" className="cyclone__seat-editor-title">{mode === 'create' ? t('cyclone.seat.createTitle') : t('cyclone.seat.editTitle', { title: initial?.title || '' })}</h2>

      <label className="cyclone__seat-editor-label" htmlFor={id + '-agent'}>{t('cyclone.seat.agent')}</label>
      <select id={id + '-agent'} value={agentId} onChange={e => setAgentId(e.target.value)} className="cyclone__seat-editor-field">
        {agents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
      </select>
      {mode === 'edit' && <div className="cyclone__seat-editor-hint">{t('cyclone.seat.agentChangedHint')}</div>}

      <label className="cyclone__seat-editor-label" htmlFor={id + '-name'}>{t('cyclone.seat.name')}</label>
      <input id={id + '-name'} value={title} onChange={e => setTitle(e.target.value)} placeholder={t('cyclone.seat.namePlaceholder')} className="cyclone__seat-editor-field" />
      <div className="cyclone__seat-editor-hint">{t('cyclone.seat.nameHint')}</div>

      <label className="cyclone__seat-editor-label" htmlFor={id + '-rolePrompt'}>{t('cyclone.seat.rolePrompt')}</label>
      <textarea id={id + '-rolePrompt'} value={rolePrompt} onChange={e => setRolePrompt(e.target.value)} rows={5}
        placeholder={t('cyclone.seat.rolePlaceholder')}
        className="cyclone__seat-editor-field" />

      <label className="cyclone__seat-editor-toggle">
        <input type="checkbox" checked={override} onChange={e => setOverride(e.target.checked)} />
        <span>{t('cyclone.seat.override')}</span>
      </label>
      <div className="cyclone__seat-editor-hint">
        {override
          ? t('cyclone.seat.overrideOn')
          : t('cyclone.seat.overrideOff')}
      </div>

      <label className="cyclone__seat-editor-label" htmlFor={id + '-duty'}>{t('cyclone.seat.duty')}</label>
      <div className="cyclone__seat-editor-duty">
        <input id={id + '-duty'} value={duty} onChange={e => setDuty(e.target.value)} placeholder={t('cyclone.seat.dutyPlaceholder')}
          className="cyclone__seat-editor-field" />
        <button onClick={genDuty} disabled={genning || !agentId} className="secondary-action-btn" style={{ whiteSpace: 'nowrap' }}>
          {genning ? t('cyclone.seat.generating') : t('cyclone.seat.generate')}
        </button>
      </div>
      <div className="cyclone__seat-editor-hint">{t('cyclone.seat.generateHint')}</div>

      <div className="cyclone__seat-editor-actions">
        <button onClick={submit} disabled={busy || !agentId || !title.trim()} className="primary-cta-btn">
          {busy ? t('cyclone.seat.saving') : t(mode === 'create' ? 'cyclone.seat.create' : 'cyclone.seat.save')}
        </button>
        <button onClick={onCancel} disabled={busy} className="secondary-action-btn">{t('common.cancel')}</button>
      </div>
      </section>
    </div>
  );
}
