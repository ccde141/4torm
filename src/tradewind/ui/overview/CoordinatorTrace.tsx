import { useCallback, useEffect, useState } from 'react';
import { StatusBadge } from '../../../components/common/ControlPrimitives';
import { useLocale } from '../../../i18n/LocaleContext';
import { NodeConversationDialog } from '../chat/NodeConversationDialog';
import { OverviewFeedback } from './OverviewFeedback';
import { readCoordinatorDetail, subscribeCoordinatorTrace } from './overview-client';
import { statusTone } from './overview-model';
import { useOverviewQuery } from './useOverviewQuery';

export function CoordinatorTrace({ id, onClose }: { id: string; onClose(): void }) {
  const { t, locale } = useLocale();
  const [disconnected, setDisconnected] = useState(false);
  const load = useCallback((signal: AbortSignal) => readCoordinatorDetail(id, signal), [id]);
  const detail = useOverviewQuery(id, load, disconnected ? 5_000 : undefined);
  const retry = detail.retry;
  useEffect(() => {
    const source = subscribeCoordinatorTrace(id);
    let timer: number | undefined;
    const update = () => {
      if (timer !== undefined) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        retry();
      }, 400);
    };
    source.onopen = () => { setDisconnected(false); update(); };
    source.onerror = () => setDisconnected(true);
    source.onmessage = update;
    source.addEventListener('snapshot', update);
    source.addEventListener('changed', update);
    return () => { window.clearTimeout(timer); source.close(); };
  }, [id, retry]);

  const call = detail.data?.call;
  return <NodeConversationDialog className="tw-overview-dialog" title={t('tradewind.overview.trace')}
    closeLabel={t('tradewind.overview.close')} onClose={onClose}>
    <div className="tw-overview-dialog__body">
      {call && <header className="tw-overview__trace-heading"><h3>{call.objective}</h3>
        <StatusBadge tone={statusTone(call.state)}>{t(`tradewind.overview.status.${call.state}`)}</StatusBadge>
        {(call.sourceTitle || call.sourceSessionId) && <p>{t('tradewind.overview.source',
          { title: call.sourceTitle || call.sourceSessionId || '' })}</p>}
      </header>}
      <OverviewFeedback {...detail} />
      {disconnected && <p className="tw-overview__muted" role="status">{t('tradewind.overview.traceDisconnected')}</p>}
      <ol className="tw-overview__timeline">
        {detail.data?.events.map((event, index) =>
          <li key={`${event.type}:${event.at ?? ''}:${index}`} data-event={event.type}>
            <header><strong>{t(`tradewind.overview.event.${event.type}`)}{event.tool ? ` · ${event.tool}` : ''}</strong>
              {event.at && <time dateTime={event.at}>{new Date(event.at).toLocaleTimeString(locale)}</time>}
            </header>
            <pre>{event.text}</pre>
          </li>)}
      </ol>
      {detail.data?.events.length === 0 && <p className="tw-overview__muted">{t('tradewind.overview.noTrace')}</p>}
    </div>
  </NodeConversationDialog>;
}
