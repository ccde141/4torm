import assert from 'node:assert/strict';
import test from 'node:test';
import { rebuildPausedRunPlan, type ConvectionRunPlan } from './run-plan.js';

test('重编只授予待发席次：前轮已结束，同轮失败或跳过也不自动重试', () => {
  const history: ConvectionRunPlan['steps'] = [
    { agentId: 'a', roundIndex: 1, state: 'completed' },
    { agentId: 'b', roundIndex: 1, state: 'completed' },
    { agentId: 'a', roundIndex: 2, state: 'failed' },
    { agentId: 'b', roundIndex: 2, state: 'skipped' },
  ];
  const plan: ConvectionRunPlan = { runId: 'r', mode: 'multi', state: 'paused',
    roundIndex: 2, totalRounds: 3, currentStepIndex: history.length,
    steps: [...history, { agentId: 'c', roundIndex: 2, state: 'waiting' }] };
  const next = rebuildPausedRunPlan(plan, ['b', 'new', 'a'])!;
  assert.equal(next.currentStepIndex, history.length);
  assert.deepEqual(next.steps.slice(0, history.length), history);
  assert.deepEqual(next.steps.slice(history.length).map(step => [step.roundIndex, step.agentId, step.state]),
    [[2, 'new', 'waiting'], [3, 'b', 'waiting'], [3, 'new', 'waiting'], [3, 'a', 'waiting']]);
});
