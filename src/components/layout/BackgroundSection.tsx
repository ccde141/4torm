import { useState } from 'react';
import {
  applyBackground,
  type SkinConfig,
  type BackgroundType,
} from '../../store/skin';
import BackgroundConfigModal from './BackgroundConfigModal';
import { useLocale } from '../../i18n/LocaleContext';

const fieldModes = [['none', 'off'], ['contour', 'contour'], ['wind', 'wind']] as const;

interface Props {
  config: SkinConfig;
  onApply: (next: SkinConfig) => void;
}

export default function BackgroundSection({ config, onApply }: Props) {
  const { t } = useLocale();
  const [modalOpen, setModalOpen] = useState(false);
  const bgType = config.background?.type ?? 'none';

  const handleTypeChange = (type: BackgroundType) => {
    setModalOpen(false);
    onApply(applyBackground(type));
  };

  return (
    <div className="skin-panel__field">
      <div className="skin-panel__field-label">{t('skin.overlays.field')}</div>
      <div className="skin-panel__texture-row" role="group" aria-label={t('skin.overlays.field')}>
        {fieldModes.map(([type, label]) => <button key={type} type="button" className="skin-panel__texture-btn"
          aria-pressed={bgType === type} onClick={() => handleTypeChange(type)}>{t(`skin.overlays.${label}`)}</button>)}
      </div>
      {bgType !== 'none' && <button type="button" className="skin-panel__config-btn"
        aria-expanded={modalOpen} onClick={() => setModalOpen(open => !open)}>
        <span aria-hidden="true">⚙ </span>{t('skin.overlays.adjust')}
      </button>}
      {modalOpen && bgType !== 'none' && (
        <BackgroundConfigModal
          config={config}
          onApply={onApply}
          onClose={() => setModalOpen(false)}
        />
      )}
    </div>
  );
}
