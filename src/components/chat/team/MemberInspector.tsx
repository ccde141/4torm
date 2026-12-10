import { backendFetch } from '../../../lib/backend-client';
import BoundedText from '../../../engine/text-display/BoundedText';
import { useEffect, useState } from 'react';
import { renderTextWithCode } from '../../../engine/markdown';
import { useLocale } from '../../../i18n/LocaleContext';
import { assignmentPhaseLabel, type en } from './messages';
import { assignmentTitle, assignmentTone, matchingAssignmentReport, type AssignmentRow } from './team-assignments';
import { memberStatus, reportStatus, type TeamContextMessage, type TeamMember, type TeamReport } from './types';
import { TeamAssignmentReport } from './TeamAssignmentReport';
import { TeamReadingFold } from './TeamReadingFold';

type Words = typeof en;

interface MemberContextProps {
  agentId: string; sessionId: string; memberId: string; revision: number; refresh?: number; w: Words; active?: boolean;
}

function useMemberContext({ agentId, sessionId, memberId, revision, refresh, active = true }: MemberContextProps) {
  const [messages, setMessages] = useState<TeamContextMessage[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ agentId, sessionId, memberId });
    void backendFetch(`/api/conversation/team/context?${params}`, { signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
      const body: { messages: TeamContextMessage[] } = await response.json();
      if (!controller.signal.aborted) { setMessages(body.messages); setError(''); }
    }).catch(cause => { if (!controller.signal.aborted) setError(String(cause)); });
    return () => controller.abort();
  }, [active, agentId, sessionId, memberId, revision, refresh]);
  return { messages, error };
}

function MemberTranscriptBody({ messages, error, w }: ReturnType<typeof useMemberContext> & { w: Words }) {
  const [query, setQuery] = useState('');
  const visible = messages?.filter(message => JSON.stringify(message).toLowerCase().includes(query.toLowerCase()));
  return <section className="session-team-transcript">
    <small>{w.contextHint}</small>
    <input aria-label={w.search} placeholder={w.search} value={query} onChange={event => setQuery(event.target.value)} />
    {error && <p role="alert">{error}</p>}
    {!messages && !error && <p>{w.loading}</p>}
    {visible?.length === 0 && <p>{w.noContext}</p>}
    {visible?.map((message, index) => <article key={index} className={`session-team-message is-${message.role}`}>
      {message.role === 'assistant' && message.content && <><small>{w.assistant}</small><div className="session-team-markdown">{renderTextWithCode(message.content)}</div></>}
      {message.role !== 'assistant' && <details open={query.trim() ? true : undefined}>
        <summary>{w[message.role]}<span className="session-team-preview">{message.content.replace(/\s+/g, ' ').slice(0, 100)}</span></summary>
        <p><BoundedText text={message.content} /></p>
      </details>}
      {message.toolCalls?.map(call => <details key={call.id}><summary>{call.name}</summary><pre className="monsoon-dispatch-output"><BoundedText text={call.arguments ?? ''} /></pre></details>)}
    </article>)}
  </section>;
}

export function MemberContextFolds(props: MemberContextProps & { initialOpen?: boolean }) {
  const { w } = props;
  const [open, setOpen] = useState(props.initialOpen ?? false);
  const [tab, setTab] = useState<'transcript' | 'memberTools'>('transcript');
  const context = useMemberContext({ ...props, active: props.active !== false && open });
  return <TeamReadingFold title={w.memberRecords} kind="records" open={open} onToggle={setOpen}>
    {open && <>
      <small>{w.memberScope}</small>
      <nav className="session-team-tabs" aria-label={w.memberRecords}>
        {(['transcript', 'memberTools'] as const).map(key =>
          <button key={key} type="button" className="work-control" aria-pressed={tab === key} onClick={() => setTab(key)}>{w[key]}</button>)}
      </nav>
      {tab === 'transcript' ? <MemberTranscriptBody {...context} w={w} /> : <MemberTools {...context} w={w} />}
    </>}
  </TeamReadingFold>;
}

function MemberTools({ messages, error, w }: ReturnType<typeof useMemberContext> & { w: Words }) {
  const { t } = useLocale();
  const records = memberToolRecords(messages ?? []);
  return <>
    {error && <p role="alert">{error}</p>}
    {!messages && !error && <p>{w.loading}</p>}
    {messages && !records.length && <p>{w.noMemberTools}</p>}
    {records.map((record, index) => <details key={index}>
      <summary>{record.name ? <code>{record.name}</code> : w.tool}</summary>
      {(record.arguments || record.result) && <dl className="monsoon-dispatch-fields">
        {record.arguments && <><dt>{t('chat.tool.params')}</dt><dd><pre><BoundedText text={record.arguments} /></pre></dd></>}
        {record.result && <><dt>{t('chat.tool.result')}</dt><dd><pre><BoundedText text={record.result} /></pre></dd></>}
      </dl>}
    </details>)}
  </>;
}

interface ToolRecord { name?: string; arguments?: string; result?: string }

function memberToolRecords(messages: TeamContextMessage[]): ToolRecord[] {
  const records: ToolRecord[] = [];
  const currentBatch = new Map<string, ToolRecord>();
  for (const message of messages) {
    if (message.role !== 'tool') currentBatch.clear();
    for (const call of message.toolCalls ?? []) {
      const record = { name: call.name, arguments: call.arguments };
      currentBatch.set(call.id, record);
      records.push(record);
    }
    if (message.role === 'tool') {
      const record = message.toolCallId ? currentBatch.get(message.toolCallId) : undefined;
      if (record) record.result = message.content;
      else records.push({ result: message.content });
    }
  }
  return records;
}

export function MemberInspector({
  member, reports, agentId, sessionId, revision, w, active, onOpenDispatch, assignments, onOpenAssignment,
}: {
  member: TeamMember; reports: TeamReport[]; agentId: string; sessionId: string; revision: number; w: Words; active: boolean;
  onOpenDispatch?: () => void; assignments: readonly AssignmentRow[];
  onOpenAssignment(assignment: AssignmentRow): void;
}) {
  const [latest, ...previous] = assignments;
  const linkedReports = new Set(assignments.map(row =>
    row.report?.id ?? matchingAssignmentReport(reports, row.selection.dispatch)?.id));
  const otherReports = reports.filter(report => !linkedReports.has(report.id));
  const hasWork = previous.length > 0 || otherReports.length > 0;
  return <>
    <header className="session-team-record__identity"><h3>{member.name}</h3></header>
    <div className="session-team-reading">
      {latest ? <MemberAssignmentActivity key={latest.key} row={latest} reports={reports} w={w} active={active}
        onOpenDispatch={onOpenDispatch} /> : <div className="session-team-reading__focus">
        <strong>{w[memberStatus(member, reports)]}</strong>
        {!hasWork && <p>{w.noAssignments}</p>}
      </div>}
      {hasWork && <PreviousMemberWork rows={previous} reports={otherReports} w={w} active={active}
        onOpenAssignment={onOpenAssignment} />}
      <MemberContextFolds agentId={agentId} sessionId={sessionId} memberId={member.id} revision={revision} w={w}
        active={active} initialOpen={member.lifecycle === 'dismissed'} />
      <TeamReadingFold title={w.configuration} kind="settings">
        <dl className="session-team-reading__settings">
          {([
            ['mission', w.mission], ['rolePrompt', w.role], ['taskContext', w.context], ['constraints', w.constraints],
          ] as const).map(([field, label]) =>
            <div key={field}><dt>{label}</dt><dd>{member[field] || '—'}</dd></div>)}
        </dl>
      </TeamReadingFold>
    </div>
  </>;
}

function MemberAssignmentActivity({ row, reports, w, active, onOpenDispatch }: {
  row: AssignmentRow; reports: TeamReport[]; w: Words; active: boolean; onOpenDispatch?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const phase = row.state === 'running' ? assignmentPhaseLabel(w, row.run?.phase) : w[row.state];
  const tool = row.state === 'running' && (row.run?.phase === 'tool-exec' || row.run?.phase === 'tool-completed')
    ? row.run.tool : undefined;
  const report = row.report ?? matchingAssignmentReport(reports, row.selection.dispatch);
  const preview = row.selection.events.findLast(event => event.stage === 'reported')?.preview;
  const result = row.state !== 'running' && (report?.content || preview);
  const lead = result ? reportLead(result) : undefined;
  return <>
    <section className="session-team-reading__focus">
      <div className="session-team-reading__status" role="status" data-work-tone={assignmentTone(row.state)}>
        <span className="session-team-signal" aria-hidden="true" />
        <strong>{phase}</strong>
        {tool && <code>{tool}</code>}
      </div>
      <h4>{assignmentTitle(row.task) || w.dispatchTask}</h4>
      {onOpenDispatch && <button type="button" className="session-team-reading__link work-control"
        onClick={onOpenDispatch}>{w.viewRecord} <span aria-hidden="true">→</span></button>}
    </section>
    {result && <TeamReadingFold title={report?.content ? w.reports : w.reportPreview} kind="report" lead={lead}
      open={open} onToggle={setOpen}>
      {open && <TeamAssignmentReport report={report} preview={preview} truncated={false} w={w} active={active} />}
    </TeamReadingFold>}
  </>;
}

function reportLead(text: string): string | undefined {
  const line = text.trimStart().slice(0, 240).split(/\r?\n/, 1)[0].trim();
  if (!line || /^(?:```|~~~|#|>|\||[-*+]\s|\d+[.)]\s)/.test(line)) return;
  return line.replace(/`([^`]+)`|\*\*([^*]+)\*\*/g, (_, code: string | undefined, strong: string | undefined) =>
    code ?? strong ?? '');
}

function PreviousMemberWork({ rows, reports, w, active, onOpenAssignment }: {
  rows: readonly AssignmentRow[]; reports: TeamReport[]; w: Words; active: boolean;
  onOpenAssignment(assignment: AssignmentRow): void;
}) {
  const [open, setOpen] = useState(false);
  return <TeamReadingFold title={w.earlierAssignments} count={rows.length + reports.length} kind="progress"
    open={open} onToggle={setOpen}>
    <ul className="session-team-reading__past">
      {rows.map(row => <li key={row.key}>
        <button type="button" className="work-control" onClick={() => onOpenAssignment(row)}>
          <span>{assignmentTitle(row.task) || w.dispatchTask}</span><small>{w[row.state]}</small>
        </button>
      </li>)}</ul>
    {open && reports.toReversed().map(report => <UnmatchedMemberReport key={report.id} report={report} active={active} w={w} />)}
  </TeamReadingFold>;
}

function UnmatchedMemberReport({ report, active, w }: { report: TeamReport; active: boolean; w: Words }) {
  const [open, setOpen] = useState(false);
  return <details className="session-team-reading__older-report" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{assignmentTitle(report.task) || w.dispatchTask}<small>{w[reportStatus(report)]}</small></summary>
    {open && <>
      <details><summary>{w.dispatchTask}</summary><p><BoundedText text={report.task} /></p></details>
      <TeamAssignmentReport report={report} truncated={false} w={w} active={active} />
    </>}
  </details>;
}
