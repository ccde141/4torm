import { useLocale } from '../../i18n/LocaleContext';
import type { ImageOmission } from '../../types';

export function ImageOmissionNotice({ omission, onReattach, blocked }: {
  omission: ImageOmission;
  onReattach?: () => void;
  blocked?: boolean;
}) {
  const { t } = useLocale();
  return <div className="monsoon-image-omission">
    <span role="status">{t(blocked ? 'chat.images.requiredBlocked'
      : omission.included ? 'chat.images.omission' : 'chat.images.omissionAll', {
      included: omission.included, omitted: omission.omitted,
    })}</span>
    {onReattach && <button type="button" className="chat__msg-action-btn" onClick={onReattach}>
      {t('chat.images.reattachOmitted')}
    </button>}
  </div>;
}
