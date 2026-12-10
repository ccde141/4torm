import { useLocale } from '../../../i18n/LocaleContext';
import { formatTimestamp } from '../../../utils/time';

export function CycloneMessageTime({ timestamp }: { timestamp?: string | number }) {
  const { locale } = useLocale();
  const date = timestamp === undefined ? undefined : new Date(timestamp);
  if (!date || !Number.isFinite(date.getTime())) {
    return <span className="chat__timestamp">{locale === 'en-US' ? 'Time not recorded' : '时间未记录'}</span>;
  }
  const iso = date.toISOString();
  return <time className="chat__timestamp" dateTime={iso} title={formatTimestamp(iso, true)}>
    {formatTimestamp(iso)}
  </time>;
}
