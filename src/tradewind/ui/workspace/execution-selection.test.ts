import assert from 'node:assert/strict';
import test from 'node:test';
import { selectWorkflowExecution, projectExecutionReceipts } from './execution-selection';

test('changing workflow never reuses another workflow or node execution', () => {
  const facts = [
    { operationId: 'W1', title: 'One', status: 'running' as const, runId: 'R1' },
    { operationId: 'node:W2:A', parentOperationId: 'W2', title: 'Node', status: 'running' as const, runId: 'round' },
    { operationId: 'W2', title: 'Two', status: 'waiting' as const, runId: 'R2' },
  ];
  assert.equal(selectWorkflowExecution(facts, 'W2', 1)?.runId, 'R2');
  assert.equal(selectWorkflowExecution(facts, 'missing', 1), undefined);
  assert.equal(selectWorkflowExecution(facts, 'W2', 1, { probe: facts[0], afterRevision: 1 })?.runId, 'R2');
});
test('accepted start resists an older probe; matching terminal fact replaces its receipt', () => {
  const receipt = { operationId: 'W1', title: 'One', status: 'running' as const, runId: 'new' };
  const old = { ...receipt, runId: 'old', status: 'completed' as const };
  const pending = { probe: receipt, afterRevision: 1 };
  assert.equal(selectWorkflowExecution([old], 'W1', 1, pending)?.runId, 'new');
  assert.equal(selectWorkflowExecution([{ ...receipt, status: 'completed' }], 'W1', 2, pending)?.status, 'completed');
});

test('a new receipt cannot inherit a previous run\'s waiting children or affect another workflow', () => {
  const receipt = { operationId: 'W1', title: 'One', status: 'running' as const, runId: 'new' };
  const facts = [{ ...receipt, runId: 'old', status: 'completed' as const },
    { operationId: 'node:W1:A', parentOperationId: 'W1', title: 'Old gate', status: 'waiting' as const, phase: 'human-gate' },
    { operationId: 'W2', title: 'Other', status: 'running' as const, runId: 'other' }];
  const pending = { W1: { probe: receipt, afterRevision: 1 } };
  assert.deepEqual(projectExecutionReceipts(facts, 1, pending), [facts[2], receipt]);
  const current = [{ ...receipt, status: 'completed' as const }, facts[2]];
  assert.deepEqual(projectExecutionReceipts(current, 2, pending), current);
});

test('a post-receipt catalog preserves a replacement run and its waiting gate', () => {
  const pending = { probe: { operationId: 'W', title: 'Workflow', status: 'queued' as const, runId: 'accepted' },
    afterRevision: 3 };
  const actual = { operationId: 'W', title: 'Workflow', status: 'waiting' as const, runId: 'replacement' };
  const gate = { operationId: 'gate', parentOperationId: 'W', title: 'Gate', status: 'waiting' as const, phase: 'human-gate' };
  assert.equal(selectWorkflowExecution([actual, gate], 'W', 4, pending), actual);
  assert.deepEqual(projectExecutionReceipts([actual, gate], 4, { W: pending }), [actual, gate]);
});

test('a durable terminal lookup replaces the receipt when the live catalog has no run', () => {
  const probe = { operationId: 'W', title: 'Workflow', status: 'queued' as const, runId: 'accepted' };
  const pending = { probe, afterRevision: 3 };
  assert.equal(selectWorkflowExecution([], 'W', 4, pending), undefined);
  const terminal = { ...probe, status: 'crashed' as const };
  assert.equal(selectWorkflowExecution([], 'W', 5, { ...pending, probe: terminal, verified: true }), terminal);
});
