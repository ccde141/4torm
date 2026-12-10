import { randomUUID } from 'node:crypto';
import type { ContextMessage } from '../../shared/types.js';
import { mutateTeam, readTeam } from './storage.js';
import { enforcePermissions, validateContext, validateDefinition } from './validation.js';
import { teamError, type MemberDefinition, type MemberReport, type TeamMember, type TeamOutcome, type TeamOwner,
  type TeamPermissions, type TeamState } from './types.js';
import { TeamMailbox } from './mailbox.js';

const processIdentity = randomUUID();

function findMember(state: TeamState, id: string): TeamMember {
  const member = state.members.find(item => item.id === id);
  if (!member) throw teamError('TEAM_MEMBER_NOT_FOUND');
  return member;
}
function runningMember(state: TeamState, id: string, runId: string, runtimeId: string): TeamMember {
  const member = findMember(state, id);
  if (member.lifecycle !== 'active' || member.run?.id !== runId
    || member.run.status !== 'running' || member.run.runtimeId !== runtimeId) throw teamError('TEAM_RUN_CONFLICT');
  return member;
}
function report(state: TeamState, member: TeamMember, outcome: TeamOutcome, content: string): void {
  if (!member.run) throw teamError('TEAM_RUN_CONFLICT');
  member.run.status = outcome;
  member.run.phase = outcome;
  delete member.run.tool;
  member.run.updatedAt = new Date().toISOString();
  for (const message of state.messages ?? []) if (message.direction === 'to-member'
    && message.runId === member.run.id && message.status === 'queued') message.status = 'undelivered';
  state.reports.push({ id: randomUUID(), memberId: member.id, runId: member.run.id,
    ...(member.run.requestId ? { requestId: member.run.requestId } : {}),
    task: member.run.task, outcome, content, acknowledged: false, createdAt: new Date().toISOString() });
}
function validRequestId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(value);
}
function sameDefinition(member: TeamMember, definition: MemberDefinition): boolean {
  return member.name === definition.name && member.mission === definition.mission
    && member.rolePrompt === definition.rolePrompt && member.taskContext === definition.taskContext
    && member.constraints === definition.constraints
    && JSON.stringify(member.permissions) === JSON.stringify(definition.permissions);
}

/** Session-owned durable state; execution and model activation belong to a separate runner. */
export class TeamStore {
  private readonly owner: TeamOwner;
  constructor(private readonly dataDir: string, owner: TeamOwner, private readonly runtimeId = processIdentity) {
    this.owner = { ...owner };
  }
  read(): Promise<TeamState> { return readTeam(this.dataDir, this.owner); }
  mailbox(): TeamMailbox { return new TeamMailbox(this.dataDir, this.owner); }

  async create(value: unknown, parent: TeamPermissions): Promise<TeamMember> {
    validateDefinition(value);
    enforcePermissions(value.permissions, parent);
    const definition: MemberDefinition = structuredClone(value);
    return mutateTeam(this.dataDir, this.owner, state => {
      const member: TeamMember = { ...definition, id: randomUUID(), lifecycle: 'active', context: [],
        recruitedAt: new Date().toISOString() };
      state.members.push(member);
      return member;
    });
  }

  async createAndStart(value: unknown, task: string, parent: TeamPermissions, requestId: string) {
    if (typeof task !== 'string' || !task.trim()) throw teamError('TEAM_INVALID_TASK');
    if (!validRequestId(requestId)) throw teamError('TEAM_INVALID_REQUEST_ID');
    validateDefinition(value);
    enforcePermissions(value.permissions, parent);
    const definition: MemberDefinition = structuredClone(value);
    return mutateTeam(this.dataDir, this.owner, state => {
      const current = state.members.find(item => item.run?.requestId === requestId);
      const prior = state.reports.find(item => item.requestId === requestId);
      if (current || prior) {
        const member = current ?? findMember(state, prior!.memberId);
        const previous = current?.run ?? prior!;
        if (previous.task !== task || !sameDefinition(member, definition)) throw teamError('TEAM_REQUEST_CONFLICT');
        const run = current?.run ?? { id: prior!.runId, runtimeId: this.runtimeId,
          requestId, task, status: prior!.outcome };
        return { memberId: member.id, ...run, replayed: true };
      }
      const member: TeamMember = { ...definition, id: randomUUID(), lifecycle: 'active', context: [],
        recruitedAt: new Date().toISOString(),
        run: { id: randomUUID(), runtimeId: this.runtimeId, task, requestId, status: 'running',
          startedAt: new Date().toISOString() } };
      state.members.push(member);
      return { memberId: member.id, ...member.run!, replayed: false };
    });
  }

  async start(memberId: string, task: string, parent: TeamPermissions, requestId?: string) {
    if (typeof task !== 'string' || !task.trim()) throw teamError('TEAM_INVALID_TASK');
    if (requestId !== undefined && !validRequestId(requestId)) throw teamError('TEAM_INVALID_REQUEST_ID');
    const policy = structuredClone(parent);
    return mutateTeam(this.dataDir, this.owner, state => {
      const member = findMember(state, memberId);
      enforcePermissions(member.permissions, policy);
      if (requestId) {
        const existing = state.members.find(item => item.run?.requestId === requestId);
        const prior = state.reports.find(item => item.requestId === requestId);
        if (existing || prior) {
          if ((existing?.id ?? prior?.memberId) !== memberId || (existing?.run?.task ?? prior?.task) !== task) throw teamError('TEAM_REQUEST_CONFLICT');
          const run = existing?.run ?? { id: prior!.runId, runtimeId: this.runtimeId, requestId, task, status: prior!.outcome };
          return { ...run, replayed: true };
        }
      }
      if (member.lifecycle === 'dismissed') throw teamError('TEAM_MEMBER_DISMISSED');
      if (member.run?.status === 'running') throw teamError('TEAM_MEMBER_BUSY');
      enforcePermissions(member.permissions, policy);
      member.run = { id: randomUUID(), runtimeId: this.runtimeId, task, status: 'running',
        startedAt: new Date().toISOString(), ...(requestId ? { requestId } : {}) };
      return { ...member.run, replayed: false };
    });
  }

  async checkpoint(memberId: string, runId: string, context: ContextMessage[]): Promise<void> {
    validateContext(context);
    const snapshot = structuredClone(context);
    await mutateTeam(this.dataDir, this.owner, state => {
      runningMember(state, memberId, runId, this.runtimeId).context = snapshot;
    });
  }

  async finish(memberId: string, runId: string, outcome: TeamOutcome, content: string): Promise<MemberReport> {
    if (!['completed', 'failed', 'aborted', 'crashed'].includes(outcome) || typeof content !== 'string') {
      throw teamError('TEAM_INVALID_OUTCOME');
    }
    return mutateTeam(this.dataDir, this.owner, state => {
      const prior = state.reports.find(item => item.memberId === memberId && item.runId === runId && !item.branchHistory);
      if (prior) {
        if (prior.outcome !== outcome || prior.content !== content) throw teamError('TEAM_RUN_CONFLICT');
        return prior;
      }
      const member = runningMember(state, memberId, runId, this.runtimeId);
      report(state, member, outcome, content);
      return state.reports.at(-1)!;
    });
  }

  async activity(memberId: string, runId: string, phase: string, tool?: string, recentResult?: string): Promise<void> {
    await mutateTeam(this.dataDir, this.owner, state => {
      const run = runningMember(state, memberId, runId, this.runtimeId).run!;
      Object.assign(run, { phase: run.stopReason ? 'stopping' : phase, tool, updatedAt: new Date().toISOString() });
      if (recentResult !== undefined) run.recentResult = recentResult.slice(0, 600);
    });
  }

  async requestStop(memberId: string, runId: string, reason: string): Promise<void> {
    if (typeof reason !== 'string' || !reason.trim()) throw teamError('TEAM_INVALID_STOP_REASON');
    await mutateTeam(this.dataDir, this.owner, state => {
      const member = findMember(state, memberId);
      if (member.run?.id !== runId) throw teamError('TEAM_RUN_CONFLICT');
      if (member.run.status === 'running') Object.assign(member.run,
        { stopReason: reason, phase: 'stopping', updatedAt: new Date().toISOString() });
    });
  }

  async dismiss(memberId: string): Promise<void> {
    await mutateTeam(this.dataDir, this.owner, state => {
      const member = findMember(state, memberId);
      if (member.run?.status === 'running') throw teamError('TEAM_MEMBER_BUSY');
      member.lifecycle = 'dismissed';
      member.dismissedAt ??= new Date().toISOString();
    });
  }

  async acknowledge(reportIds: string[]): Promise<MemberReport[]> {
    const ids = [...reportIds];
    return mutateTeam(this.dataDir, this.owner, state => {
      for (const id of ids) if (!state.reports.some(item => item.id === id)) throw teamError('TEAM_REPORT_NOT_FOUND');
      const changed = state.reports.filter(item => ids.includes(item.id) && !item.acknowledged);
      for (const item of changed) item.acknowledged = true;
      return changed;
    });
  }

  /** A durable context checkpoint proves delivery, independently of acknowledgement or review. */
  async delivered(reportIds: string[], runId: string, includedAt?: string): Promise<MemberReport[]> {
    if (!/^[a-zA-Z0-9_-]{1,160}$/.test(runId)
      || (includedAt !== undefined && !Number.isFinite(Date.parse(includedAt)))) throw teamError('TEAM_INVALID_DELIVERY');
    const ids = new Set(reportIds);
    return mutateTeam(this.dataDir, this.owner, state => {
      for (const id of ids) if (!state.reports.some(item => item.id === id)) throw teamError('TEAM_REPORT_NOT_FOUND');
      const reports = state.reports.filter(item => ids.has(item.id));
      for (const item of reports) item.delivery ??= { runId, ...(includedAt ? { includedAt } : {}) };
      return reports;
    });
  }

  async review(reportId: string, decision: string, reason: string): Promise<MemberReport | undefined> {
    if (!['accepted', 'continue', 'blocked'].includes(decision) || typeof reason !== 'string' || !reason.trim()) {
      throw teamError('TEAM_INVALID_REVIEW');
    }
    return mutateTeam(this.dataDir, this.owner, state => {
      const item = state.reports.find(report => report.id === reportId);
      if (!item) throw teamError('TEAM_REPORT_NOT_FOUND');
      if (item.review) {
        if (item.review.decision === decision && item.review.reason === reason) return;
        throw teamError('TEAM_REVIEW_CONFLICT');
      }
      if (decision === 'accepted') item.review = { decision, reason };
      else if (decision === 'continue') item.review = { decision, reason };
      else item.review = { decision: 'blocked', reason };
      item.acknowledged = true;
      return item;
    });
  }

  /** Call after acquiring server ownership; never treats a current-process run as crashed. */
  recoverInterrupted(): Promise<TeamState> {
    return mutateTeam(this.dataDir, this.owner, state => {
      for (const member of state.members) {
        if (member.run?.status === 'running' && member.run.runtimeId !== this.runtimeId) {
          report(state, member, 'crashed', 'Execution interrupted by server shutdown; await an explicit new assignment.');
        }
      }
      return state;
    });
  }
}
