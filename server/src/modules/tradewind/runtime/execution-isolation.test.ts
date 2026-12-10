import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { startTradewindExecution, stopActiveTradewindExecution,
  getActiveTradewindOrchestrator, isTradewindExecutionRunning } from '../../../services/tradewind-execution.js';
import { activeHumanGates } from '../../../engine/tradewind/nodes/human-gate.js';
import { activeNodeRunners } from '../../../engine/tradewind/nodes/agent.js';
import type { NodeRunner } from '../../../engine/tradewind/execution/node-runner.js';
import type { StrictEnvelopeStatus } from '../../../engine/tradewind/foundation/node-status-store.js';
import { createTradewindReadPort } from './read-adapter.js';
import { createTradewindHistoryPort } from './history-adapter.js';
import type { WorkflowGraph } from '../../../engine/tradewind/foundation/types/index.js';
import { createTradewindCommands } from './control-adapter.js';

function graph(): WorkflowGraph {
  return { nodes: ['entry', 'human-gate', 'output'].map((type, index) => ({
    id: type, type, label: type, position: { x: index * 100, y: 0 }, config: {},
  })), edges: [
    { id: 'e1', source: 'entry', sourcePort: 0, target: 'human-gate', targetPort: 0, kind: 'handoff' },
    { id: 'e2', source: 'human-gate', sourcePort: 0, target: 'output', targetPort: 0, kind: 'handoff' },
  ] };
}

test('two real workflows keep identical node IDs separate and stopping one leaves the other healthy', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tradewind-isolated-'));
  t.after(async () => { await stopActiveTradewindExecution(); await fs.rm(dataDir, { recursive: true, force: true }); });
  const start = (workflowId: string) => startTradewindExecution({ dataDir, workflowId, graph: graph(),
    initialInput: workflowId, trigger: { source: 'user' } });
  const [a, b] = await Promise.all([start('workflow-a'), start('workflow-b')]);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.notEqual(a.executionId, b.executionId);
  assert.equal(activeHumanGates.get('human-gate', a.executionId)?.envelopeContent, 'workflow-a');
  assert.equal(activeHumanGates.get('human-gate', b.executionId)?.envelopeContent, 'workflow-b');
  assert.throws(() => getActiveTradewindOrchestrator(), /execution|执行/);
  assert.throws(() => createTradewindReadPort(dataDir).nodeStatuses(), /execution|执行/);
  await assert.rejects(start('workflow-a'), /正在运行/);
  await stopActiveTradewindExecution({ executionId: a.executionId });
  assert.equal(isTradewindExecutionRunning({ executionId: b.executionId }), true);
  const second = getActiveTradewindOrchestrator({ executionId: b.executionId });
  activeHumanGates.get('human-gate', b.executionId)!.resolve({ content: 'B only' });
  assert.equal(await second!.whenSettled(), 'done');
});

test('a validation failure releases only its own start reservation', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tradewind-start-failure-'));
  t.after(async () => { await stopActiveTradewindExecution(); await fs.rm(dataDir, { recursive: true, force: true }); });
  await assert.rejects(startTradewindExecution({ dataDir, workflowId: 'invalid',
    graph: { nodes: [], edges: [] }, trigger: { source: 'user' } }));
  assert.equal(isTradewindExecutionRunning({ workflowId: 'invalid' }), false);
  const result = await startTradewindExecution({ dataDir, workflowId: 'invalid', graph: graph(),
    trigger: { source: 'user' } });
  assert.equal(result.workflowId, 'invalid');
});

test('isolated data roots may run the same workflow ID and their runtime ports cannot select each other', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'tradewind-root-isolation-'));
  const rootA = path.join(directory, 'A'); const rootB = path.join(directory, 'B');
  t.after(async () => { await stopActiveTradewindExecution(); await fs.rm(directory, { recursive: true, force: true }); });
  const start = (dataDir: string) => startTradewindExecution({ dataDir, workflowId: 'same-workflow',
    graph: graph(), trigger: { source: 'user' } });
  const [a, b] = await Promise.all([start(rootA), start(rootB)]);
  assert.throws(() => getActiveTradewindOrchestrator({ workflowId: 'same-workflow' }), /execution|执行/);
  assert.equal(getActiveTradewindOrchestrator({ workflowId: 'same-workflow', dataDir: rootA })?.getExecutionId(), a.executionId);
  assert.equal((createTradewindReadPort(rootA).nodeStatuses({ workflowId: 'same-workflow' }) as { executionId: string }).executionId, a.executionId);
  const outgoingDraft = { entries: [{ id: 'draft-1', text: 'sealed next' }], totalEntries: 1 };
  const runner = { getIdentity: () => ({ workflowId: a.workflowId, executionId: a.executionId }),
    getRuntimeState: () => ({ busy: false, paused: true, roundSource: 'envelope', runId: 'round-active' }),
    getOutgoingDraft: () => outgoingDraft };
  activeNodeRunners.set('fixture-agent', runner as unknown as NodeRunner, a.executionId);
  try {
    const statuses = (dataDir: string) => createTradewindReadPort(dataDir).nodeStatuses({ workflowId: a.workflowId }) as {
      nodes: Record<string, unknown>;
    };
    assert.deepEqual(statuses(rootA).nodes['fixture-agent'], {
      busy: false, paused: true, roundSource: 'envelope', runId: 'round-active', envelopePending: false, outgoingDraft,
    });
    assert.equal(statuses(rootB).nodes['fixture-agent'], undefined);
  } finally { activeNodeRunners.delete('fixture-agent', a.executionId); }
  await assert.rejects(createTradewindCommands(rootA).stop({ executionId: b.executionId }));
  assert.equal(isTradewindExecutionRunning({ workflowId: 'same-workflow', dataDir: rootB }), true);
});

test('strict receivers project the actual input batch, then its past receipt and archive', { timeout: 5_000 }, async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tradewind-strict-receipts-'));
  const workflowId = 'strict-receipts';
  t.after(async () => { await stopActiveTradewindExecution({ dataDir, workflowId }); await fs.rm(dataDir, { recursive: true, force: true }); });
  const definition: WorkflowGraph = {
    orchestration: 'strict',
    nodes: [
      { ...graph().nodes[0], id: 'first', label: 'first', config: { initialEnvelope: 'first body' } },
      { ...graph().nodes[0], id: 'second', label: 'second', config: { initialEnvelope: 'second body' } },
      graph().nodes[1],
      { ...graph().nodes[1], id: 'review', label: 'review' },
      graph().nodes[2],
    ],
    edges: [['first', 'human-gate'], ['second', 'human-gate'], ['human-gate', 'review'], ['review', 'output']]
      .map(([source, target], i) => ({ id: `edge-${i}`, kind: 'handoff', source, target, sourcePort: 0, targetPort: i })),
  };
  const { executionId } = await startTradewindExecution({ dataDir, workflowId, graph: definition, trigger: { source: 'user' } });
  const run = getActiveTradewindOrchestrator({ dataDir, workflowId, executionId })!;
  const port = createTradewindReadPort(dataDir);
  const projected = () => (port.nodeStatuses({ workflowId, executionId }) as {
    strictEnvelopes?: Record<string, StrictEnvelopeStatus>;
  }).strictEnvelopes;
  async function waitForGate(nodeId: string) {
    for (let attempts = 0; attempts < 100; attempts++) {
      const gate = activeHumanGates.get(nodeId, executionId);
      if (gate) return gate;
      await delay(10);
    }
    return assert.fail(`Gate ${nodeId} did not receive its inputs`);
  }

  const firstGate = await waitForGate('human-gate');
  const batch = projected()?.['human-gate']?.current;
  assert.equal(batch?.total, 2);
  assert.deepEqual(batch?.items.map(item => [item.source, item.content, item.portIndex]).sort(), [
    ['first', 'first body', 0], ['second', 'second body', 1],
  ]);
  assert.equal(projected()?.first?.previous?.items[0].content, 'first body');
  firstGate.resolve({ content: 'edited batch' });
  const review = await waitForGate('review');
  assert.equal(projected()?.['human-gate']?.current, undefined);
  assert.deepEqual(projected()?.['human-gate']?.previous, batch);
  assert.equal(projected()?.review?.current?.items[0].content, 'edited batch');
  review.resolve({ content: 'reviewed output' });
  assert.equal(await run.whenSettled(), 'done');
  assert.equal(projected(), undefined);

  const receipts = await createTradewindHistoryPort(dataDir).events({ workflowId, executionId,
    nodeId: 'human-gate', eventType: 'handoff-received', limit: 10 });
  assert.deepEqual(receipts.items.map(item => [item.source, item.target, item.handoffContent?.content]).sort(), [
    ['first', 'human-gate', 'first body'], ['human-gate', 'review', 'edited batch'],
    ['second', 'human-gate', 'second body'],
  ]);
});
