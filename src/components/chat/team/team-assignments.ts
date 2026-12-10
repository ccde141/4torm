import type { MemberStatus, TeamDispatchSelection, TeamMember, TeamReport, TeamSnapshot } from './types';

type Dispatch = TeamDispatchSelection['dispatch'];
type Review = NonNullable<TeamReport['review']>['decision'];
type AssignmentState = Review | 'running' | 'dispatched' | 'reported' | 'awaitingReview' | 'unreviewed'
  | 'failed' | 'aborted' | 'crashed' | 'snapshot';

export function assignmentKey(dispatch: Dispatch): string {
  return JSON.stringify([dispatch.memberId, dispatch.runId ?? dispatch.reportId ?? dispatch.id]);
}

export function memberAssignment(member: TeamMember): TeamDispatchSelection | undefined {
  if (!member.run) return;
  return { dispatch: { id: member.run.id, memberId: member.id, memberName: member.name,
    runId: member.run.id, preview: member.run.task }, events: [] };
}

export interface AssignmentRow {
  key: string;
  selection: TeamDispatchSelection;
  memberName: string;
  task?: string;
  report?: TeamReport;
  run?: TeamMember['run'];
  state: AssignmentState;
  ended: boolean;
}

export function assignmentTone(state: AssignmentState | MemberStatus) {
  if (state === 'running' || state === 'dispatched') return 'working';
  if (state === 'blocked' || state === 'continue') return 'attention';
  if (state === 'failed' || state === 'crashed') return 'error';
  if (state === 'completed' || state === 'accepted' || state === 'reported' || state === 'awaitingReview') return 'success';
  return 'idle';
}

export function matchingAssignmentReport(reports: readonly TeamReport[],
  dispatch: Pick<Dispatch, 'memberId' | 'runId' | 'reportId'>): TeamReport | undefined {
  return reports.find(report => report.memberId === dispatch.memberId && (
    dispatch.runId ? report.runId === dispatch.runId : report.id === dispatch.reportId
  ));
}

export function assignmentRow(selection: TeamDispatchSelection, snapshot: TeamSnapshot | null, fetched?: TeamReport): AssignmentRow {
  const { dispatch, events } = selection;
  const member = snapshot?.members.find(candidate => candidate.id === dispatch.memberId);
  const run = dispatch.runId && member?.run?.id === dispatch.runId ? member.run : undefined;
  const report = fetched ?? matchingAssignmentReport(snapshot?.reports ?? [], dispatch);
  const reported = events.findLast(event => event.stage === 'reported');
  const reviewed = events.findLast(event => event.stage === 'reviewed');
  const decision = report?.review?.decision ?? reviewed?.decision;
  const outcome = report?.outcome ?? reported?.outcome ?? run?.status;
  const acknowledged = report?.acknowledged || events.some(event => event.stage === 'acknowledged');
  const included = events.some(event => event.stage === 'injected');
  const state = assignmentState(outcome, decision, acknowledged, included, !!(report || reported));
  const ended = state === 'accepted' || state === 'failed' || state === 'aborted' || state === 'crashed'
    || state === 'unreviewed' || state === 'snapshot';
  return { key: assignmentKey(dispatch), selection, memberName: member?.name || dispatch.memberName || dispatch.memberId,
    task: report?.task || run?.task || dispatch.preview, report, run, state, ended };
}

function assignmentState(outcome: string | undefined, decision: string | undefined,
  acknowledged: boolean, included: boolean, reported: boolean): AssignmentState {
  if (outcome === 'running') return 'running';
  if (outcome === 'snapshot') return 'snapshot';
  if (decision === 'accepted' || decision === 'continue' || decision === 'blocked') return decision;
  if (outcome === 'failed' || outcome === 'aborted' || outcome === 'crashed') return outcome;
  if (acknowledged) return 'unreviewed';
  if (included) return 'awaitingReview';
  if (reported || outcome === 'completed') return 'reported';
  return 'dispatched';
}

export function projectAssignments(dispatches: ReadonlyMap<string, TeamDispatchSelection>, snapshot: TeamSnapshot | null,
  selected?: TeamDispatchSelection): AssignmentRow[] {
  const candidates = new Map<string, TeamDispatchSelection>();
  const add = (selection: TeamDispatchSelection) => {
    const key = assignmentKey(selection.dispatch);
    if (!candidates.has(key)) candidates.set(key, selection);
  };
  for (const dispatch of [...dispatches.values()].reverse()) add(dispatch);
  if (selected) add(selected);
  for (const member of snapshot?.members ?? []) {
    const run = memberAssignment(member);
    if (run) add(run);
  }
  for (const report of [...(snapshot?.reports ?? [])].reverse()) add({
    dispatch: { id: report.id, memberId: report.memberId, runId: report.runId, reportId: report.id, preview: report.task },
    events: [],
  });
  return [...candidates.values()].map(item => assignmentRow(item, snapshot));
}

export function assignmentTitle(task?: string): string | undefined {
  const firstLine = task?.trim().replace(/^(?:任务目标|目标|task objective|objective)[ \t]*[:：]\s*/i, '')
    .split(/\r?\n/, 1)[0];
  if (!firstLine) return;
  const letters = Array.from(firstLine);
  return letters.length > 72 ? `${letters.slice(0, 71).join('')}…` : firstLine;
}
