import { assignmentTitle, assignmentTone } from './team-assignments';
import { memberStatus, type TeamMember, type TeamReport } from './types';
import type { en } from './messages';
import './team-member-graph.css';

export function TeamMemberGraph({ mainName, members, reports, selectedId, w, onSelect }: {
  mainName: string; members: TeamMember[]; reports?: TeamReport[]; selectedId?: string; w: typeof en;
  onSelect(memberId: string): void;
}) {
  return <div className="session-team-graph">
    <div className="session-team-graph__root">
      <strong title={mainName}>{mainName}</strong><small>{w.main}</small>
    </div>
    <ul className="session-team-graph__branches">
      {members.map(member => {
        const status = memberStatus(member, reports);
        const subject = assignmentTitle(member.run?.task);
        const selected = member.id === selectedId;
        return <li key={member.id} data-running={status === 'running' || undefined} data-selected={selected || undefined}>
          <button type="button" className="session-team-graph__node work-control" aria-pressed={selected} data-work-tone={assignmentTone(status)}
            onClick={() => onSelect(member.id)}>
            <strong title={member.name}>{member.name}</strong>
            <small><span className="session-team-signal" aria-hidden="true" />{w[status]}</small>
            {subject && <span className="session-team-graph__subject" title={subject}>{subject}</span>}
          </button>
        </li>;
      })}
    </ul>
  </div>;
}
