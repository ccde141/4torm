import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocale } from '../../../../i18n/LocaleContext';
import { listWorkflowRuns, readWorkflowRun, type WorkflowRun, type WorkflowRunSummary } from './records-client';
import { useRecordQuery, useVisibleRecordRefresh } from './useRecordQuery';
import { recordWords, runDuration, statusLabel } from './record-copy';
import { RunContents } from './RunContents';
import { RunRecovery } from './RunRecovery';
import './records.css';

interface Props { workflowId: string; refreshKey?: string; initialExecutionId?: string | null; onOpenRun?: (run: WorkflowRun) => void }

export function RecordsPanel(props: Props) {
  return <RecordsWorkspace key={props.workflowId} {...props} />;
}

function RecordsWorkspace({ workflowId, refreshKey = '', initialExecutionId, onOpenRun }: Props) {
  const { locale } = useLocale();
  const english = locale === 'en-US';
  const w = recordWords(english);
  const [cursors, setCursors] = useState<Array<string | undefined>>([undefined]);
  const [revision, setRevision] = useState(0);
  const [liveRevision, setLiveRevision] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(initialExecutionId ?? null);
  const cursor = cursors.at(-1);
  const load = useCallback(() => listWorkflowRuns(workflowId, cursor), [workflowId, cursor]);
  const liveRefreshKey = `${refreshKey}:${liveRevision}`;
  const query = useRecordQuery(`${workflowId}:${cursor ?? ''}`, load, `${revision}:${liveRefreshKey}`);
  const detachedId = selectedId && query.data && !query.data.items.some(item => item.executionId === selectedId)
    ? selectedId : null;
  const loadDetached = useCallback(() => detachedId ? readWorkflowRun(workflowId, detachedId) : Promise.resolve(null),
    [workflowId, detachedId]);
  const detached = useRecordQuery(`${workflowId}:${detachedId ?? ''}`, loadDetached);
  const selected = query.data?.items.find(item => item.executionId === selectedId)
    ?? detached.data ?? (!detachedId ? query.data?.items[0] : undefined);
  useVisibleRecordRefresh(!cursor && selected?.status === 'running', query.loading, setLiveRevision);
  return <section className="tw-records tw-records--workspace" aria-label={w.title}>
    <header className="tw-records-heading"><h3>{w.title}</h3>
      <button type="button" className="tw-record-action work-control"
        onClick={() => { setCursors([undefined]); setRevision(value => value + 1); }}>
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor"
          strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2.5 7a5.5 5.5 0 1 1 .8 4M2.5 3.5V7H6" />
        </svg>{w.refresh}
      </button>
    </header>
    {query.loading && <p role="status" className="tw-record-empty">{w.loading}</p>}
    {query.error && <p role="alert" className="tw-record-error">{query.error}</p>}
    {query.data?.items.length === 0 && <p className="tw-record-empty">{w.noRuns}</p>}
    {query.data && query.data.items.length > 0 && <div className="tw-records-content">
      <aside className="tw-record-run-list" aria-label={w.run}>
        <div className="tw-record-run-items">
          {query.data.items.map(run => <RunButton key={run.executionId} run={run} english={english}
            selected={run.executionId === selected?.executionId} onSelect={() => setSelectedId(run.executionId)} />)}
        </div>
        <nav className="tw-record-pagination" aria-label={w.title}>
          <button disabled={cursors.length === 1} onClick={() => { setSelectedId(null); setCursors(value => value.slice(0, -1)); }}>{w.before}</button>
          <span>{cursors.length}</span>
          <button disabled={!query.data.nextCursor} onClick={() => {
            if (query.data?.nextCursor) { setSelectedId(null); setCursors(value => [...value, query.data?.nextCursor]); }
          }}>{w.after}</button>
        </nav>
      </aside>
      {selected ? <div className="tw-record-run-detail"><RunHeading key={`heading:${selected.executionId}`}
        run={selected} english={english} onOpenRun={onOpenRun} />
        {selected.status === 'crashed' && <RunRecovery key={selected.executionId} workflowId={workflowId}
          executionId={selected.executionId} english={english} refreshKey={`${revision}:${liveRefreshKey}`}
          onContinued={() => setRevision(value => value + 1)} />}
        <RunContents key={`contents:${selected.executionId}`} workflowId={workflowId}
          executionId={selected.executionId} english={english} revision={revision} liveRefreshKey={liveRefreshKey} /></div>
        : <p className={detached.error ? 'tw-record-error' : 'tw-record-empty'} role={detached.error ? 'alert' : 'status'}>
          {detached.error || (detachedId && detached.loading ? w.loading : w.choose)}</p>}
    </div>}
  </section>;
}

function RunButton({ run, english, selected, onSelect }: {
  run: WorkflowRunSummary; english: boolean; selected: boolean; onSelect(): void;
}) {
  const duration = runDuration(run, english);
  const date = new Date(run.startTime);
  return <button type="button" className="tw-record-run work-control" data-run-status={run.status}
    onClick={onSelect} aria-pressed={selected}>
    <time dateTime={run.startTime}>
      {date.toLocaleString(english ? 'en-US' : 'zh-CN', { dateStyle: 'short', timeStyle: 'medium' })}
    </time>
    <span className="tw-record-run-meta">
      <RunStatus status={run.status} english={english} />
      {duration && <span title={recordWords(english).duration}>{duration}</span>}
    </span>
  </button>;
}

function RunStatus({ status, english }: { status: WorkflowRunSummary['status']; english: boolean }) {
  const paths: Record<WorkflowRunSummary['status'], string> = {
    completed: 'm3.2 8 3 3 6.6-6.6',
    running: 'M8 4.5V8l2 1.5M14 8a6 6 0 1 1-12 0 6 6 0 0 1 12 0Z',
    aborted: 'M4 4h8v8H4z',
    failed: 'm4 4 8 8m0-8-8 8',
    crashed: 'M8 3.4v5.3m0 3.6h.01',
  };
  return <span className="tw-record-status">
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[status]} /></svg>
    {statusLabel(status, english)}
  </span>;
}

function RunHeading({ run, english, onOpenRun }: {
  run: WorkflowRunSummary; english: boolean; onOpenRun?: Props['onOpenRun'];
}) {
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const w = recordWords(english);
  async function open() {
    if (!onOpenRun || opening) return;
    setOpening(true);
    setError('');
    try {
      const result = await readWorkflowRun(run.workflowId, run.executionId);
      if (mounted.current) onOpenRun(result);
    } catch (error) {
      if (mounted.current) setError(error instanceof Error ? error.message : String(error));
    } finally { if (mounted.current) setOpening(false); }
  }
  return <header className="tw-record-run-heading" data-run-status={run.status}>
    <div className="tw-record-run-heading-top">
      <RunStatus status={run.status} english={english} />
      {onOpenRun && <button type="button" className="tw-record-action work-control"
        disabled={opening} onClick={() => void open()}><span aria-hidden="true">↗</span>{opening ? w.opening : w.open}</button>}
    </div>
    <RunFacts run={run} english={english} />
    {run.errorMessage && <p className="tw-record-error" role="alert">{run.errorMessage}</p>}
    {error && <p className="tw-record-error" role="alert">{error}</p>}
  </header>;
}

function RunFacts({ run, english }: { run: WorkflowRunSummary; english: boolean }) {
  const w = recordWords(english);
  const language = english ? 'en-US' : 'zh-CN';
  const duration = runDuration(run, english);
  return <>
    <dl className="tw-record-run-facts">
      <div><dt>{w.started}</dt><dd><time dateTime={run.startTime}>{new Date(run.startTime).toLocaleString(language)}</time></dd></div>
      {run.endTime && <div><dt>{w.ended}</dt><dd><time dateTime={run.endTime}>{new Date(run.endTime).toLocaleString(language)}</time></dd></div>}
      {duration && <div><dt>{w.duration}</dt><dd>{duration}</dd></div>}
    </dl>
    <details className="tw-record-run-id"><summary>{w.executionId}</summary><code>{run.executionId}</code></details>
  </>;
}

export default RecordsPanel;
