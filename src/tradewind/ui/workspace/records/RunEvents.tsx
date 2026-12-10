import { useCallback, useState, type FormEvent } from 'react';
import MarkdownText from '../../../../engine/text-display/MarkdownText';
import { readWorkflowRunEvents, type RunEventView, type WorkflowRunEvent } from './records-client';
import { useRecordQuery } from './useRecordQuery';
import { EVENT_TYPES, envelopeTextPreview, eventLabel, presentRunEvent, recordWords } from './record-copy';
import { RecordEventBody } from './RecordEventBody';
import './run-events.css';

interface Scope { workflowId: string; executionId: string; english: boolean }
interface Props extends Scope {
  revision: number;
  liveRefreshKey: string;
  view: RunEventView;
  nodes: readonly { id: string; label: string }[];
}
interface Filters { eventType?: string; since?: string; until?: string }
type Words = ReturnType<typeof recordWords>;
const CUSTOM_TYPE = '__custom__';

export function RunEvents({ workflowId, executionId, english, revision, liveRefreshKey, view, nodes }: Props) {
  const [filters, setFilters] = useState<Filters>({});
  const [showAll, setShowAll] = useState(false);
  const [cursors, setCursors] = useState<Array<string | undefined>>([undefined]);
  const cursor = cursors.at(-1);
  const projectedView = showAll ? undefined : view;
  const load = useCallback((signal: AbortSignal) => readWorkflowRunEvents({ workflowId, executionId, ...filters,
    ...(projectedView ? { view: projectedView } : {}), ...(cursor ? { cursor } : {}) }, signal),
  [workflowId, executionId, filters, projectedView, cursor]);
  const key = JSON.stringify([workflowId, executionId, projectedView, filters, cursor]);
  const live = cursors.length === 1 && !filters.since && !filters.until;
  const query = useRecordQuery(key, load, `${revision}:${live ? liveRefreshKey : ''}`);
  const w = recordWords(english);
  const title = view === 'handoffs' ? w.handoffs : w.timeline;
  const rows = historyRows(query.data?.items ?? [], view);
  return <section className="tw-history-stream" aria-label={title}>
    <header className="tw-history-stream__header">
      <h4>{view === 'timeline' && !showAll ? w.keyEvents : title}</h4>
      {view === 'timeline' && <label className="tw-history-stream__all">
        <input type="checkbox" checked={showAll} onChange={event => {
          setShowAll(event.target.checked);
          setCursors([undefined]);
          setFilters(({ since, until }) => ({ since, until }));
        }} />
        {w.showAllEvents}
      </label>}
    </header>
    <HistoryFilters english={english} showTypes={showAll} onApply={next => {
      setFilters(next);
      setCursors([undefined]);
    }} />
    {query.loading && <p role="status" className="tw-record-empty">{w.loading}</p>}
    {query.error && <p role="alert" className="tw-record-error">{query.error}</p>}
    {query.data && <>
      {rows.length === 0 && <p className="tw-record-empty">{w.noEvents}</p>}
      {rows.length > 0 && <ol className="tw-history-stream__rows">{rows.map(({ event, sent }) => <EventRow
        key={event.eventOffset} workflowId={workflowId} executionId={executionId} event={event} sent={sent}
        nodes={nodes} english={english} handoffs={view === 'handoffs'} />)}</ol>}
      {!query.data.scannedToEnd && <p className="tw-record-caption">
        {query.data.nextCursor ? w.moreScan : w.partial}</p>}
      {(cursors.length > 1 || query.data.nextCursor) && <nav className="tw-record-pagination" aria-label={title}>
        <button type="button" disabled={cursors.length === 1 || query.loading}
          onClick={() => setCursors(previous => previous.slice(0, -1))}>{w.before}</button>
        <span>{cursors.length}</span>
        <button type="button" disabled={!query.data.nextCursor || query.loading} onClick={() => {
          const next = query.data?.nextCursor;
          if (next) setCursors(previous => [...previous, next]);
        }}>{w.after}</button>
      </nav>}
    </>}
  </section>;
}

function HistoryFilters({ english, showTypes, onApply }: {
  english: boolean; showTypes: boolean; onApply(filters: Filters): void;
}) {
  const [filterError, setFilterError] = useState('');
  const w = recordWords(english);
  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const since = iso(data.get('since'));
    const until = iso(data.get('until'));
    if (since && until && Date.parse(since) > Date.parse(until)) { setFilterError(w.invalidTime); return; }
    setFilterError('');
    const type = String(data.get('eventType') ?? '');
    const eventType = type === CUSTOM_TYPE ? String(data.get('customType') ?? '').trim() : type;
    onApply({ ...(eventType ? { eventType } : {}), ...(since ? { since } : {}), ...(until ? { until } : {}) });
  }
  return <details className="tw-history-stream__filters">
    <summary>{w.eventFilters}</summary>
    <form className="tw-record-filters" onSubmit={apply}>
      {showTypes && <EventTypeFields english={english} words={w} />}
      <label>{w.since}<input name="since" type="datetime-local" step="1" /></label>
      <label>{w.until}<input name="until" type="datetime-local" step="1" /></label>
      <button type="submit">{w.filter}</button>
    </form>
    {filterError && <p className="tw-record-error" role="alert">{filterError}</p>}
  </details>;
}

function EventTypeFields({ english, words: w }: { english: boolean; words: Words }) {
  const [type, setType] = useState('');
  return <>
    <label>{w.eventType}<select name="eventType" value={type} onChange={event => setType(event.target.value)}>
      <option value="">{w.allEventTypes}</option>
      {EVENT_TYPES.map(id => <option key={id} value={id}>{eventLabel(id, english)}</option>)}
      <option value={CUSTOM_TYPE}>{w.customEventType}</option>
    </select></label>
    {type === CUSTOM_TYPE && <label>{w.eventTypeCode}<input name="customType" maxLength={160} required /></label>}
  </>;
}

interface HistoryRow { event: WorkflowRunEvent; sent?: WorkflowRunEvent }

function historyRows(events: WorkflowRunEvent[], view: RunEventView): HistoryRow[] {
  const ordered = [...events].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp) || a.eventOffset - b.eventOffset);
  if (view === 'timeline') return ordered.map(event => ({ event }));
  const received = new Set(ordered.filter(event => event.eventTypeId === 'handoff-received').map(event => event.handoffId));
  const sent = new Map(ordered.filter(event => event.eventTypeId === 'handoff-sent' && event.handoffId)
    .map(event => [event.handoffId, event]));
  return ordered.filter(event => event.eventTypeId !== 'handoff-sent' || !event.handoffId || !received.has(event.handoffId))
    .map(event => ({ event, sent: event.eventTypeId === 'handoff-received' && event.handoffId ? sent.get(event.handoffId) : undefined }));
}

function EventRow({ workflowId, executionId, english, event, sent, nodes, handoffs }:
  Scope & HistoryRow & { nodes: Props['nodes']; handoffs: boolean }) {
  const w = recordWords(english);
  const fact = presentRunEvent(event, nodes, english);
  const identity = fact.route ?? fact.node;
  const date = new Date(event.timestamp);
  const locale = english ? 'en-US' : 'zh-CN';
  const body = event.handoffContent;
  const preview = handoffs && body?.content ? envelopeTextPreview(body.content) : undefined;
  return <li className="tw-history-event" data-work-tone={fact.tone}>
    <time className="tw-history-event__time" dateTime={event.timestamp} title={date.toLocaleString(locale)}>
      <strong>{date.toLocaleTimeString(locale)}</strong><span>{date.toLocaleDateString(locale)}</span>
    </time>
    <div className="tw-history-event__content">
      <div className="tw-history-event__heading">
        {identity && <strong>{identity}</strong>}
        <span className="tw-history-event__status">{fact.title}</span>
      </div>
      {preview && <p className="tw-history-event__preview">{preview}</p>}
      {fact.message && !preview && <p className="tw-history-event__preview">{fact.message}</p>}
      {handoffs && (body && body.content.trim()
        ? <EnvelopeDetails body={body} id={`${executionId}:${event.eventOffset}`} words={w} />
        : <p className="tw-history-event__note">{body ? w.previewEmptyEnvelope : w.missingEnvelope}</p>)}
      {sent && <p className="tw-history-event__note">{w.handoffTracking} <time dateTime={sent.timestamp}>
        {new Date(sent.timestamp).toLocaleTimeString(locale)}
      </time></p>}
      <RawEvent event={event} workflowId={workflowId} executionId={executionId} english={english} />
    </div>
  </li>;
}

function EnvelopeDetails({ body, id, words }: { body: NonNullable<WorkflowRunEvent['handoffContent']>; id: string; words: Words }) {
  const [expanded, setExpanded] = useState(false);
  return <details className="tw-history-event__detail tw-history-event__envelope"
    onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>{words.readEnvelope}</summary>
    {expanded && <div className="tw-history-event__body">
      <MarkdownText text={body.content} id={id} />
      {body.truncated && <p className="tw-history-event__note">{words.truncatedEnvelope}</p>}
    </div>}
  </details>;
}

function RawEvent({ event, workflowId, executionId, english }: Scope & { event: WorkflowRunEvent }) {
  const [expanded, setExpanded] = useState(false);
  const w = recordWords(english);
  return <details className="tw-history-event__detail" onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>{w.rawEvent}</summary>
    {expanded && <>
      <dl className="tw-history-event__fields">
        <div><dt>{w.rawEventType}</dt><dd><code>{event.eventTypeId}</code></dd></div>
        {event.nodeId && <div><dt>{w.rawEventNode}</dt><dd><code>{event.nodeId}</code></dd></div>}
      </dl>
      {event.hasPayload && <RecordEventBody workflowId={workflowId} executionId={executionId}
        eventOffset={event.eventOffset} english={english} />}
    </>}
  </details>;
}

function iso(value: FormDataEntryValue | null): string | undefined {
  const text = String(value ?? '');
  return text ? new Date(text).toISOString() : undefined;
}
