import BoundedText from '../../engine/text-display/BoundedText';
import { useLocale } from '../../i18n/LocaleContext';
import './tool-record-details.css';
import { ProcessScrollText } from './ProcessScrollText';

/** Generic disclosure for specialized cards; all fields come from the original tool record. */
export default function ToolRecordDetails({ params, result, trackEdgeDistance }: {
  params?: Record<string, unknown>; result?: string; trackEdgeDistance?: boolean;
}) {
  const { t, locale } = useLocale();
  return <details className="tool-record-details">
    <summary>{locale === 'en-US' ? 'Parameters and result' : '参数与结果'}</summary>
    {params && Object.keys(params).length > 0 && <section><small>{t('chat.tool.params')}</small>
      {trackEdgeDistance ? <ProcessScrollText label={t('chat.tool.params')} text={JSON.stringify(params, null, 2)} maxHeight={280} />
        : <pre><BoundedText text={JSON.stringify(params, null, 2)} /></pre>}</section>}
    {result !== undefined && <section><small>{t('chat.tool.result')}</small>
      {trackEdgeDistance ? <ProcessScrollText label={t('chat.tool.result')} text={result} maxHeight={280} />
        : <pre><BoundedText text={result} /></pre>}</section>}
  </details>;
}
