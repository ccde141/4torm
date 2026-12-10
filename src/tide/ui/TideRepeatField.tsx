import { useState } from 'react';
import { GlassOptionPicker } from '../../components/common/GlassOptionPicker';
import { useLocale } from '../../i18n/LocaleContext';
import { parseTideRepeatCountInput } from './tide-form-values';

export default function TideRepeatField({ value, onChange, disabled = false }: {
  value: number; onChange: (value: number) => void; disabled?: boolean;
}) {
  const { t } = useLocale();
  const [emptyCount, setEmptyCount] = useState(false);
  const label = t('tide.create.repeatLabel');
  return <div className="tide-form__field">
    <span className="tide-form__field-label" aria-hidden="true">{label}</span>
    <div className="tide-form__repeat">
      <GlassOptionPicker label={label} className="tide-form__repeat-picker"
        value={value === -1 ? 'forever' : 'limited'} disabled={disabled}
        options={[
          { value: 'forever', label: t('tide.create.repeatForever') },
          { value: 'limited', label: t('tide.create.repeatLimited') },
        ]}
        onChange={mode => { setEmptyCount(false); onChange(mode === 'forever' ? -1 : 1); }} />
      {value !== -1 && !disabled && <label className="tide-form__count">
        <input type="number" min={0} step={1} required value={emptyCount ? '' : value} aria-label={t('tide.create.repeatCount')}
          onChange={event => {
            const raw = event.target.value;
            setEmptyCount(raw === '');
            if (raw !== '') onChange(parseTideRepeatCountInput(raw));
          }} />
        <span>{t('tide.create.times')}</span>
      </label>}
    </div>
  </div>;
}
