import { useState } from 'react';
import { setFeatureCoordinatorModel, type FeatureCoordinatorSettings } from '../../api/delegation-settings';
import { useLocale } from '../../i18n/LocaleContext';
import type { ModelOption } from '../../llm';
import './feature-coordinator-model-form.css';

interface Props {
  initial: FeatureCoordinatorSettings;
  models: readonly ModelOption[];
  inheritedLabel?: string;
  onSaved?: (settings: FeatureCoordinatorSettings) => void;
  onSavingChange?: (saving: boolean) => void;
}

export function FeatureCoordinatorModelForm({ initial, models, inheritedLabel, onSaved, onSavingChange }: Props) {
  const { locale, t } = useLocale();
  const english = locale === 'en-US';
  const [binding, setBinding] = useState(initial);
  const [modelKey, setModelKey] = useState(initial.modelKey ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const unchanged = modelKey === (binding.modelKey ?? '');
  const availability = (english
    ? { unconfigured: 'Not configured', unknown: 'Model availability unconfirmed', online: 'Model online', offline: 'Model offline' }
    : { unconfigured: '未配置', unknown: '模型状态待确认', online: '模型在线', offline: '模型离线' })[binding.availability];
  const inherited = inheritedLabel ?? t('config.coordinator.unconfigured');
  const missingModel = binding.modelKey && !models.some(model => model.key === binding.modelKey)
    ? binding.modelKey : null;

  async function save() {
    if (saving || unchanged) return;
    setSaving(true);
    onSavingChange?.(true);
    setError('');
    setSaved(false);
    let next: FeatureCoordinatorSettings;
    try {
      next = await setFeatureCoordinatorModel(initial.feature, modelKey || null);
    } catch (failure) {
      setError((failure as Error).message);
      return;
    } finally {
      setSaving(false);
      onSavingChange?.(false);
    }
    setBinding(next);
    setModelKey(next.modelKey ?? '');
    setSaved(true);
    onSaved?.(next);
  }

  return <form className="feature-coordinator-form" onSubmit={event => { event.preventDefault(); void save(); }}>
    <label className="feature-coordinator-form__field">
      <span>{english ? 'Coordinator model' : '统筹模型'}</span>
      <select disabled={saving} value={modelKey} onChange={event => {
        setModelKey(event.target.value); setSaved(false); setError('');
      }}>
        <option value="">{inherited}</option>
        {missingModel && <option value={missingModel} disabled>
          {t('recall.missing', { model: missingModel })}
        </option>}
        {models.map(model => <option key={model.key} value={model.key}>{model.label}</option>)}
      </select>
    </label>
    <p role="status" data-availability={binding.modelKey === null ? 'unconfigured' : binding.availability}>
      {binding.modelKey === null ? inherited : availability}{saved ? (english ? ' · Saved' : ' · 已保存') : ''}
    </p>
    {binding.modelKey && binding.availability === 'offline' && <p>{t('config.coordinator.offline')}</p>}
    {error && <p className="feature-coordinator-form__error" role="alert">{error}</p>}
    <button type="submit" className="primary-cta-btn" disabled={saving || unchanged}>
      {t(saving ? 'compaction.saving' : 'common.save')}
    </button>
  </form>;
}
