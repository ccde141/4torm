/**
 * 皮肤面板 - 徽标 section
 *
 * 提供：开关 + 主标题 / 副标题文字输入。
 * 徽标显示在 Sidebar footer（Orbitron 字体，渐变跟随强调色）。
 */

import React from 'react';
import { patchBadge, DEFAULT_BADGE, type SkinConfig } from '../../store/skin';
import { useLocale } from '../../i18n/LocaleContext';

interface Props {
  config: SkinConfig;
  onApply: (next: SkinConfig) => void;
}

const BadgeSection: React.FC<Props> = ({ config, onApply }) => {
  const { t } = useLocale();
  const badge = config.badge ?? DEFAULT_BADGE;

  return (
    <section className="skin-panel__group">
      <label className="skin-panel__switch-row">
        <span className="skin-panel__label-text">{t('skin.badge')}</span>
        <input
          type="checkbox"
          role="switch"
          className="skin-panel__switch"
          checked={badge.enabled}
          onChange={e => onApply(patchBadge({ enabled: e.target.checked }))}
        />
      </label>

      {badge.enabled && (
        <div className="skin-panel__badge-fields">
          <input
            type="text"
            className="skin-panel__text-input"
            value={badge.text}
            placeholder={t('skin.badge.title')}
            aria-label={t('skin.badge.title')}
            maxLength={24}
            onChange={e => onApply(patchBadge({ text: e.target.value }))}
          />
          <input
            type="text"
            className="skin-panel__text-input"
            value={badge.subtitle}
            placeholder={t('skin.badge.subtitle')}
            aria-label={t('skin.badge.subtitle')}
            maxLength={36}
            onChange={e => onApply(patchBadge({ subtitle: e.target.value }))}
          />
        </div>
      )}
    </section>
  );
};

export default BadgeSection;
