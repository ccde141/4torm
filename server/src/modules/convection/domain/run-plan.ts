import { frameworkError } from '../../../engine/shared/framework-error.js';
import type { ConvectionSeatResults } from './session-snapshot.js';

export interface ConvectionRunPlanInput {
  mode: 'single' | 'round' | 'multi';
  speakerIds?: string[];
  rounds?: number;
}

export interface ConvectionRunPlan {
  mode: ConvectionRunPlanInput['mode'];
  runId: string;
  state: 'running' | 'pause_pending' | 'paused';
  roundIndex: number;
  totalRounds: number;
  currentStepIndex: number;
  steps: Array<{
    agentId: string;
    roundIndex: number;
    state: 'waiting' | 'speaking' | 'completed' | 'failed' | 'skipped';
  }>;
}

export function createRunPlan(runId: string, members: readonly string[],
  input: ConvectionRunPlanInput = { mode: 'round' }): ConvectionRunPlan {
  const ids = input.speakerIds ?? members;
  const totalRounds = input.rounds ?? (input.mode === 'multi' ? 2 : 1);
  if (!['single', 'round', 'multi'].includes(input.mode) || !Array.isArray(ids) || !ids.length
    || new Set(ids).size !== ids.length || ids.some(id => !members.includes(id))
    || (input.mode === 'single' && ids.length !== 1)
    || !Number.isInteger(totalRounds) || (input.mode === 'multi'
      ? totalRounds < 2 || totalRounds > 5 : totalRounds !== 1)) {
    throw frameworkError({ code: 'CONVECTION_PLAN_INVALID', kind: 'validation',
      message: '请检查参会成员、席次与轮数', source: 'convection.plan', retryable: false });
  }
  return { mode: input.mode, runId, state: 'running', roundIndex: 1, totalRounds, currentStepIndex: 0,
    steps: Array.from({ length: totalRounds }, (_, index) =>
      ids.map(agentId => ({ agentId, roundIndex: index + 1, state: 'waiting' as const }))).flat() };
}

/** Human roster edits affect only seats that have yet to speak in this and later rounds. */
export function rebuildPausedRunPlan(plan: ConvectionRunPlan, members: readonly string[]): ConvectionRunPlan | undefined {
  const history = plan.steps.slice(0, plan.currentStepIndex);
  const scheduled = plan.mode === 'single' ? members.filter(id => id === plan.steps[0]?.agentId) : members;
  const remaining: ConvectionRunPlan['steps'] = [];
  for (let roundIndex = plan.roundIndex; roundIndex <= plan.totalRounds; roundIndex++) {
    const finished = new Set(history.filter(step => step.roundIndex === roundIndex).map(step => step.agentId));
    for (const agentId of scheduled) {
      if (!finished.has(agentId)) remaining.push({ agentId, roundIndex, state: 'waiting' });
    }
  }
  if (!remaining.length) return undefined;
  return { ...plan, roundIndex: remaining[0].roundIndex, steps: [...history, ...remaining] };
}

export function countPlanSeats(plan: ConvectionRunPlan): ConvectionSeatResults {
  const results = { completed: 0, failed: 0, skipped: 0, total: plan.steps.length };
  for (const { state } of plan.steps.slice(0, plan.currentStepIndex)) {
    if (state === 'completed' || state === 'failed' || state === 'skipped') results[state]++;
  }
  return results;
}

/** A paused saved plan can be read as pause-pending until its terminal record releases the lease. */
export function pausedConvectionRunId(plan?: ConvectionRunPlan): string | undefined {
  return plan?.state === 'paused' || plan?.state === 'pause_pending' ? plan.runId : undefined;
}
