import type { Locale } from '../../i18n/locale';

const clock = new Map<Locale, Intl.DateTimeFormat>();

export function formatMonsoonSessionTime(value: string, locale: Locale, now = new Date()): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  let formatter = clock.get(locale);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    clock.set(locale, formatter);
  }
  const time = formatter.format(date);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const chinese = locale === 'zh-CN';
  if (date.toDateString() === now.toDateString()) return `${chinese ? '今天' : 'Today'} ${time}`;
  if (date.toDateString() === yesterday.toDateString()) return `${chinese ? '昨天' : 'Yesterday'} ${time}`;
  const day = date.toLocaleDateString(locale, { year: date.getFullYear() === now.getFullYear() ? undefined : 'numeric',
    month: 'numeric', day: 'numeric' });
  return `${day} ${time}`;
}
