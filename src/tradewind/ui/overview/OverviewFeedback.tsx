import { ActionButton } from '../../../components/common/ControlPrimitives';
import { useLocale } from '../../../i18n/LocaleContext';

export function OverviewFeedback({ loading, error, retry }: { loading: boolean; error?: string; retry(): void }) {
  const { t } = useLocale();
  if (loading) return <p className="tw-overview__muted" role="status">{t('common.loading')}</p>;
  if (!error) return null;
  return <div className="tw-overview__feedback" role="alert">
    <span>{error}</span><ActionButton compact onClick={retry}>{t('tradewind.overview.retry')}</ActionButton>
  </div>;
}
