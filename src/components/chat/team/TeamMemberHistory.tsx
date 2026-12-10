import { useEffect, useRef, useState } from 'react';
import { backendFetch } from '../../../lib/backend-client';
import { formatTimestamp } from '../../../utils/time';
import type { en } from './messages';
import type { TeamMember, TeamReport, TeamSnapshot } from './types';

export function TeamMemberHistory({ agentId, sessionId, w, onSelect, selectedId }: {
  agentId: string; sessionId: string; w: typeof en; selectedId?: string;
  onSelect(member: TeamMember, reports: TeamReport[], revision: number): void;
}) {
  const [page, setPage] = useState<TeamSnapshot | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const controller = useRef<AbortController | null>(null);
  async function read(previous: TeamSnapshot | null) {
    controller.current?.abort();
    const request = new AbortController(); controller.current = request;
    setLoading(true); setError('');
    try {
      const response = await backendFetch('/api/collaboration/invoke', {
        method: 'POST', signal: request.signal, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ feature: 'monsoon', method: 'getTeam',
          input: { agentId, sessionId, view: 'dismissed',
            ...(previous ? { cursor: previous.nextCursor } : {}) },
          budget: { items: 20, textChars: 20_000 } }),
      });
      if (!response.ok) {
        const body = await response.text();
        throw new Error(body.includes('TEAM_REVISION_CONFLICT') ? w.historyChanged : `HTTP ${response.status}`);
      }
      const next: TeamSnapshot = await response.json();
      if (!request.signal.aborted) setPage(previous ? { ...next,
        members: [...previous.members, ...next.members], reports: [...previous.reports, ...next.reports] } : next);
    } catch (cause) {
      if (!request.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause));
    } finally { if (!request.signal.aborted) setLoading(false); }
  }
  useEffect(() => {
    void read(null);
    return () => controller.current?.abort();
    // The history list owns its snapshot; refresh and pagination are explicit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId, sessionId]);
  return <section className="session-team-history" aria-label={w.dismissedMembers}>
    <header><button type="button" className="work-control" disabled={loading} onClick={() => void read(null)}>{w.refresh}</button></header>
    {error && <p role="alert">{error}</p>}
    {!page && loading && <p>{w.loading}</p>}
    {page?.members.length === 0 && <p>{w.noDismissed}</p>}
    {page?.members.map(member => {
      const dismissed = member.dismissedAt && formatTimestamp(member.dismissedAt, true);
      return <button key={member.id} type="button" className="session-team-history-row work-control" aria-pressed={member.id === selectedId}
        onClick={() => onSelect(member, page.reports.filter(report => report.memberId === member.id), page.revision)}>
        <strong>{member.name}</strong>
        {dismissed && <time dateTime={member.dismissedAt} title={`${w.dismissedAt} · ${dismissed}`}>{dismissed.slice(0, 10)}</time>}
      </button>;
    })}
    {page?.nextCursor && <button type="button" className="work-control" disabled={loading} onClick={() => void read(page)}>
      {loading ? w.loading : w.loadMore}</button>}
  </section>;
}
