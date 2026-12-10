import { useEffect, useState } from 'react';
import { backendFetch } from '../../../lib/backend-client';
import BoundedText from '../../../engine/text-display/BoundedText';
import { formatTimestamp } from '../../../utils/time';
import { MemberContextFolds } from './MemberInspector';
import { TeamAssignmentReport } from './TeamAssignmentReport';
import { TeamReadingFold } from './TeamReadingFold';
import { assignmentPhaseLabel, type en } from './messages';
import { assignmentRow, assignmentTitle, assignmentTone, matchingAssignmentReport, type AssignmentRow } from './team-assignments';
import type { TeamReport, TeamSnapshot } from './types';

type Words = typeof en;

function useAssignmentReport(agentId: string, sessionId: string, row: AssignmentRow, reportId: string | undefined,
  snapshot: TeamSnapshot | null, refresh: number, active: boolean) {
  const { memberId, runId } = row.selection.dispatch;
  const local = row.report;
  const offset = snapshot?.activeCount !== undefined && snapshot.dismissedCount !== undefined
    ? snapshot.activeCount + snapshot.dismissedCount : undefined;
  const shouldFetch = active && !!(runId || reportId) && (!local || !!snapshot?.truncated)
    && (!!reportId || (!!snapshot && row.state !== 'running'));
  const [lookup, setLookup] = useState<{ report?: TeamReport; truncated?: boolean; error?: string }>({});
  useEffect(() => {
    if (!shouldFetch) return;
    const controller = new AbortController();
    // Reserve the query budget for reports when the view already knows the member count.
    void backendFetch('/api/collaboration/invoke', {
      method: 'POST', signal: controller.signal, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ feature: 'monsoon', method: 'getTeam', input: { agentId, sessionId, view: 'all', offset },
        budget: { items: 100, textChars: 40_000 } }),
    }).then(async response => {
      if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
      const result: TeamSnapshot = await response.json();
      if (!controller.signal.aborted) setLookup({
        report: matchingAssignmentReport(result.reports, { memberId, runId, reportId }), truncated: result.truncated,
      });
    }).catch(cause => {
      if (!controller.signal.aborted) setLookup(previous => ({ ...previous,
        error: cause instanceof Error ? cause.message : String(cause) }));
    });
    return () => controller.abort();
  }, [agentId, sessionId, memberId, runId, reportId, offset, refresh, shouldFetch]);
  const fetched = lookup.report;
  if (fetched && (!local || (fetched.id === local.id && fetched.content.length > local.content.length))) {
    const report = local ? { ...fetched, acknowledged: local.acknowledged, review: local.review ?? fetched.review } : fetched;
    return { report, truncated: lookup.truncated, error: lookup.error };
  }
  return { report: local, truncated: snapshot?.truncated, error: shouldFetch ? lookup.error : undefined };
}

export function TeamDispatchRecord({ agentId, sessionId, row, snapshot, refresh, w, active }: {
  agentId: string; sessionId: string; row: AssignmentRow;
  snapshot: TeamSnapshot | null; refresh: number; w: Words; active: boolean;
}) {
  const [reportOpen, setReportOpen] = useState(false);
  const { dispatch, events } = row.selection;
  const chronology = events.filter(event => event.memberId === dispatch.memberId && event.runId === dispatch.runId)
    .toSorted((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  const reported = chronology.findLast(event => event.stage === 'reported') ?? chronology.findLast(event => event.reportId);
  const { report, truncated, error } = useAssignmentReport(agentId, sessionId, row,
    reported?.reportId ?? dispatch.reportId, snapshot, refresh, active);
  const state = report && report !== row.report ? assignmentRow(row.selection, snapshot, report).state : row.state;
  const task = report?.task || row.task;
  const subject = assignmentTitle(task);
  const latest = chronology.at(-1);
  const phase = state === 'running' ? assignmentPhaseLabel(w, row.run?.phase) : w[state];
  const tool = state === 'running' && (row.run?.phase === 'tool-exec' || row.run?.phase === 'tool-completed')
    ? row.run.tool : undefined;
  const reportPreview = reported?.preview;
  const hasResult = !!(report?.content || reportPreview);
  return <section className="session-team-record" data-run-id={dispatch.runId}>
    <header className="session-team-record__identity">
      <h3>{row.memberName}</h3>
    </header>
    <div className="session-team-reading">
      <section className="session-team-reading__focus">
        <div className="session-team-reading__status session-team-record__status" role="status" data-work-tone={assignmentTone(state)}>
          <span className="session-team-signal" aria-hidden="true" />
          <strong>{phase}</strong>
          {tool && <code>{tool}</code>}
        </div>
        <h4>{subject || w.dispatchTask}</h4>
        {!hasResult && latest && <div className="session-team-record__checkpoint">
          <span>{w.assignmentProgress} · {w[latest.stage]}</span>
          <time dateTime={latest.timestamp} title={formatTimestamp(latest.timestamp, true)}>{formatTimestamp(latest.timestamp)}</time>
        </div>}
        {!hasResult && reported && <p className="monsoon-collab-workspace__objective">{w.reportUnavailable}</p>}
        {error && <p role="alert">{error}</p>}
      </section>
      {hasResult && <TeamReadingFold title={report?.content ? w.reports : w.reportPreview} kind="report"
        open={reportOpen} onToggle={setReportOpen}>
        {reportOpen && <TeamAssignmentReport report={report} preview={reportPreview} truncated={!!truncated} w={w} active={active} />}
      </TeamReadingFold>}
      {task && <TeamReadingFold title={w.dispatchTask} kind="task">
        <p className="monsoon-collab-workspace__objective"><BoundedText text={task} /></p>
      </TeamReadingFold>}
      {!!chronology.length && <TeamReadingFold title={w.dispatchTimeline} count={chronology.length} kind="progress">
        <ol className="monsoon-collab-workspace__timeline" aria-label={w.dispatchTimeline}>
          {chronology.map(event => <li key={event.id}>
            <time dateTime={event.timestamp} title={formatTimestamp(event.timestamp, true)}>{formatTimestamp(event.timestamp)}</time>
            <span>{w[event.stage]}</span>
            {event.decision && <small>{w[event.decision as keyof Words] ?? event.decision}</small>}
            {event.stage === 'reported' && event.outcome && <small>{w[event.outcome as keyof Words] ?? event.outcome}</small>}
          </li>)}
        </ol>
      </TeamReadingFold>}
      <MemberContextFolds agentId={agentId} sessionId={sessionId} memberId={dispatch.memberId}
        revision={snapshot?.revision ?? 0} refresh={refresh} w={w} active={active} />
    </div>
  </section>;
}
