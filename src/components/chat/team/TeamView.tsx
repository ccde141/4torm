import { useRef, useState } from 'react';
import { useLocale } from '../../../i18n/LocaleContext';
import { MemberInspector } from './MemberInspector';
import { TeamDispatchRecord } from './TeamDispatchRecord';
import { TeamMemberGraph } from './TeamMemberGraph';
import { TeamMemberHistory } from './TeamMemberHistory';
import { en, zh } from './messages';
import { assignmentKey, assignmentTitle, assignmentTone, memberAssignment, projectAssignments, type AssignmentRow } from './team-assignments';
import type { TeamDispatchSelection, TeamMember, TeamReport } from './types';
import type { useTeam } from './useTeam';
import './team.css';

export interface TeamViewProps {
  agentId: string;
  mainName: string;
  sessionId: string;
  team: ReturnType<typeof useTeam>;
  dispatches: ReadonlyMap<string, TeamDispatchSelection>;
  focus?: TeamDispatchSelection;
  active: boolean;
}

type MemberSelection = { kind: 'active'; id: string }
  | { kind: 'dismissed'; member: TeamMember; reports: TeamReport[]; revision: number };

export default function TeamView({ agentId, mainName, sessionId, team, dispatches, focus, active }: TeamViewProps) {
  const { locale } = useLocale();
  const w = locale === 'en-US' ? en : zh;
  const [previousFocus, setPreviousFocus] = useState(focus);
  const [selected, select] = useState(focus);
  const [memberSelection, selectMember] = useState<MemberSelection>();
  const detail = useRef<HTMLElement>(null);
  const focusChanged = focus !== previousFocus;
  if (focusChanged) {
    setPreviousFocus(focus);
    if (focus) {
      select(focus);
      selectMember(undefined);
    }
  }
  const rows = projectAssignments(dispatches, team.data, selected);
  const ongoing = rows.filter(row => !row.ended)
    .sort((a, b) => Number(b.state === 'running') - Number(a.state === 'running'));
  const ended = rows.filter(row => row.ended);
  const defaultRow = ongoing[0] ?? ended[0];
  if (active && !focusChanged && !selected && defaultRow && (team.data || team.error)) {
    select(defaultRow.selection);
  }
  const selectedRow = selected ? rows.find(row => row.key === assignmentKey(selected.dispatch))
    : defaultRow;
  const historical = memberSelection?.kind === 'dismissed' ? memberSelection : undefined;
  const member = historical?.member ?? team.data?.members.find(candidate =>
    memberSelection?.kind === 'active' && candidate.id === memberSelection.id);
  const detailKey = memberSelection
    ? JSON.stringify([memberSelection.kind, historical?.member.id ?? member?.id])
    : selectedRow?.key;
  const bringDetailIntoView = () => {
    if (matchMedia('(max-width: 700px)').matches) {
      requestAnimationFrame(() => detail.current?.scrollIntoView({ block: 'nearest' }));
    }
  };
  const choose = (item: TeamDispatchSelection) => {
    select(item);
    selectMember(undefined);
    bringDetailIntoView();
  };
  const inspect = (selection: MemberSelection) => {
    selectMember(selection);
    bringDetailIntoView();
  };
  const memberRuns = member ? rows.filter(row => row.selection.dispatch.memberId === member.id) : [];
  const currentRun = member?.run?.id;
  if (currentRun) memberRuns.sort((a, b) =>
    Number(b.selection.dispatch.runId === currentRun) - Number(a.selection.dispatch.runId === currentRun));
  const recent = memberRuns[0]?.selection ?? (member && memberAssignment(member));
  const selectedKey = memberSelection ? undefined : selectedRow?.key;
  let record = team.data && <p>{w.noAssignments}</p>;
  if (member) {
    record = <MemberInspector key={`${memberSelection?.kind}:${member.id}`} agentId={agentId} sessionId={sessionId}
      revision={historical?.revision ?? team.data?.revision ?? 0} active={active} member={member}
      reports={historical?.reports ?? team.data?.reports.filter(report => report.memberId === member.id) ?? []}
      assignments={memberRuns} w={w} onOpenDispatch={recent ? () => choose(recent) : undefined}
      onOpenAssignment={assignment => choose(assignment.selection)} />;
  } else if (memberSelection) {
    record = <p>{w.unavailable}</p>;
  } else if (selectedRow) {
    record = <TeamDispatchRecord key={selectedRow.key} agentId={agentId} sessionId={sessionId}
      row={selectedRow} snapshot={team.data} refresh={team.refresh} w={w} active={active} />;
  }
  return <div className="monsoon-collab-workspace__split session-team-assignments">
    <aside className="monsoon-collab-workspace__list session-team-rail">
      <nav className="session-team-rail__assignments" aria-label={w.assignmentList}>
        {team.error && <p role="alert">{w.unavailable} · {team.error}</p>}
        {!team.data && !team.error && <p role="status">{w.loading}</p>}
        {team.data?.truncated && <p role="status">{w.partial}</p>}
        <AssignmentGroup title={w.inProgress} rows={ongoing} selected={selectedKey} w={w} onSelect={choose} />
        <AssignmentGroup title={w.ended} rows={ended} selected={selectedKey} w={w} onSelect={choose} />
      </nav>
      <TeamMemberRoster agentId={agentId} mainName={mainName} sessionId={sessionId} team={team} selection={memberSelection}
        w={w} active={active} onSelect={inspect} />
    </aside>
    <article key={detailKey} ref={detail} className="monsoon-collab-workspace__detail">
      {record}
    </article>
  </div>;
}

function AssignmentGroup({ title, rows, selected, w, onSelect }: {
  title: string; rows: AssignmentRow[]; selected?: string; w: typeof en; onSelect(item: TeamDispatchSelection): void;
}) {
  if (!rows.length) return null;
  return <section className="monsoon-collab-workspace__group">
    <h3>{title} <span>{rows.length}</span></h3>
    <ul>{rows.map(row => <li key={row.key}><button type="button"
      className="monsoon-collab-workspace__item session-team-assignment work-tile work-control"
      aria-pressed={row.key === selected} data-work-tone={assignmentTone(row.state)} onClick={() => onSelect(row.selection)}>
      <strong className="session-team-assignment__member">{row.memberName}</strong>
      <span className="session-team-assignment__state">
        <span className="session-team-signal" aria-hidden="true" />
        {w[row.state]}
      </span>
      {row.task && <span className="session-team-assignment__subject">{assignmentTitle(row.task)}</span>}
    </button></li>)}</ul>
  </section>;
}

function TeamMemberRoster({ agentId, mainName, sessionId, team, w, selection, active, onSelect }: {
  agentId: string; mainName: string; sessionId: string; team: ReturnType<typeof useTeam>; w: typeof en; selection?: MemberSelection;
  active: boolean; onSelect(selection: MemberSelection): void;
}) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const members = team.data?.members.filter(member => member.lifecycle === 'active') ?? [];
  const count = team.data?.activeCount ?? (team.data ? members.length : undefined);
  return <section className="session-team-roster" aria-label={w.assignmentGraph}>
    <header><h3>{w.assignmentGraph}</h3>{count !== undefined && <small>{count}</small>}</header>
    <div className="session-team-roster__body">
      <TeamMemberGraph mainName={mainName} members={members} reports={team.data?.reports} w={w}
        selectedId={selection?.kind === 'active' ? selection.id : undefined}
        onSelect={id => onSelect({ kind: 'active', id })} />
      {team.data && !members.length && <p>{w.empty}</p>}
      <details className="session-team-roster__history" onToggle={event => setHistoryOpen(event.currentTarget.open)}>
        <summary>{w.dismissedMembers}</summary>
        {active && historyOpen && <TeamMemberHistory agentId={agentId} sessionId={sessionId} w={w}
          selectedId={selection?.kind === 'dismissed' ? selection.member.id : undefined}
          onSelect={(member, reports, revision) => onSelect({ kind: 'dismissed', member, reports, revision })} />}
      </details>
    </div>
  </section>;
}
