import type { TeamActivity } from '../../../types';

export interface TeamDispatchSelection {
  dispatch: Pick<TeamActivity, 'id' | 'memberId' | 'memberName' | 'runId' | 'reportId' | 'preview'>;
  events: readonly TeamActivity[];
}

export type MemberStatus = 'idle' | 'running' | 'snapshot' | 'completed' | 'failed' | 'aborted' | 'crashed' | 'dismissed' | 'accepted' | 'continue' | 'blocked';
export interface TeamMember {
  id: string; name: string; mission: string; rolePrompt: string; taskContext: string; constraints: string;
  lifecycle: 'active' | 'dismissed';
  recruitedAt?: string; dismissedAt?: string;
  run?: { id: string; task: string; status: Exclude<MemberStatus, 'idle' | 'dismissed'>; phase?: string; tool?: string };
}
export interface TeamReport {
  id: string; memberId: string; runId?: string; task: string; outcome: string; content: string; acknowledged: boolean;
  review?: { decision: 'accepted' | 'continue' | 'blocked'; reason: string };
}
export interface TeamSnapshot {
  revision: number; members: TeamMember[]; reports: TeamReport[]; truncated: boolean;
  activeCount?: number; dismissedCount?: number; total?: number; nextOffset?: number; nextCursor?: string;
}
export function memberStatus(member: TeamMember, reports: TeamReport[] = []): MemberStatus {
  if (member.lifecycle === 'dismissed') return 'dismissed';
  if (member.run?.status === 'running') return 'running';
  const report = reports.find(item => item.memberId === member.id && item.runId === member.run?.id);
  return report?.review?.decision ?? member.run?.status ?? 'idle';
}
export function reportStatus(report: TeamReport) {
  return report.review?.decision ?? (report.acknowledged ? 'unreviewed' : 'pending');
}
export interface TeamContextMessage {
  role: 'user' | 'assistant' | 'tool'; content: string; toolCallId?: string;
  toolCalls?: { id: string; name: string; arguments: string }[];
}
