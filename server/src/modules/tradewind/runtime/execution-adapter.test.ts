import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { tradewindRunDir } from '../../../services/data-paths.js';
import { createTradewindRuntimeSource } from './execution-adapter.js';
import { createTradewindWorkflowStore } from './workflow-store.js';
import { getActiveTradewindOrchestrator, startTradewindExecution,
  stopActiveTradewindExecution } from '../../../services/tradewind-execution.js';
import type { WorkflowGraph } from '../../../engine/tradewind/foundation/types/index.js';
import { FrameworkError } from '../../../engine/shared/framework-error.js';
import { handoffGraphHash, recordIndependentHandoffRound, writeHandoffCheckpoint,
  type QueuedHandoffCheckpoint } from '../../../engine/tradewind/orchestrator/handoff-checkpoint.js';
import { createTradewindRecordPort } from './record-adapter.js';

test('信风精确查询从归档恢复已切换离场的运行终态', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tradewind-inspect-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const workflowId = 'workflow-a';
  const runId = 'execution-a';
  const store = createTradewindWorkflowStore(dataDir);
  await store.save({ workflowId, name: '发布流程', graph: { nodes: [], edges: [] }, expectedRevision: null });
  const runDir = tradewindRunDir(dataDir, workflowId, runId);
  await fs.mkdir(runDir, { recursive: true });
  await fs.writeFile(path.join(runDir, 'meta.json'), JSON.stringify({
    workflowId, executionId: runId, status: 'done',
    startTime: '2026-09-30T00:00:00.000Z', endTime: '2026-09-30T00:01:00.000Z',
  }));
  await fs.writeFile(path.join(runDir, 'output.json'), JSON.stringify([
    { source: 'reviewer', content: '发布检查通过', timestamp: '2026-09-30T00:01:00.000Z' },
  ]));

  assert.deepEqual(await createTradewindRuntimeSource(dataDir, store).inspect?.({
    operationId: workflowId, runId,
  }), {
    operationId: workflowId, runId, title: '发布流程', status: 'completed',
    updatedAt: '2026-09-30T00:01:00.000Z',
    resultSummary: 'reviewer: 发布检查通过',
  });
});

test('historical handoff failures retain the committed error identity after leaving memory', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tradewind-failure-identity-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const workflowId = 'wf-failure'; const runId = 'exec-failure';
  const directory = tradewindRunDir(dataDir, workflowId, runId);
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, 'meta.json'), JSON.stringify({ workflowId, executionId: runId,
    status: 'error', errorCode: 'TRADEWIND_HANDOFF_NOT_SEALED', errorMessage: '节点没有完成有效的单目标封口' }));
  const snapshot = await createTradewindRuntimeSource(dataDir).inspect?.({ operationId: workflowId, runId });
  assert.equal(snapshot?.status, 'failed');
  assert.equal(snapshot?.errorCode, 'TRADEWIND_HANDOFF_NOT_SEALED');
  assert.equal(snapshot?.errorMessage, '节点没有完成有效的单目标封口');
});

test('exact original run waits only while a saved handoff is safe to continue', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tradewind-recovery-inspect-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const workflowId = 'workflow-recovery';
  const executionId = 'run-original';
  const runDir = tradewindRunDir(dataDir, workflowId, executionId);
  const when = '2026-09-30T00:00:00.000Z';
  const nodes = [{ id: 'entry', type: 'entry' }, { id: 'review', type: 'agent' }, { id: 'output', type: 'output' }]
    .map((node, x) => ({ ...node, label: node.id, position: { x, y: 0 }, config: {} }));
  const edges = [{ id: 'first', source: 'entry', target: 'review' }, { id: 'next', source: 'review', target: 'output' }]
    .map(edge => ({ ...edge, sourcePort: 0, targetPort: 0, kind: 'handoff' as const }));
  const graph: WorkflowGraph = { orchestration: 'handoff', nodes, edges };
  const metaFile = path.join(runDir, 'meta.json');
  await fs.mkdir(runDir, { recursive: true });
  await fs.writeFile(metaFile, JSON.stringify({ workflowId, executionId, status: 'crashed', startTime: when }));
  await fs.writeFile(path.join(runDir, 'graph-snapshot.json'), JSON.stringify(graph));
  const signal = new AbortController().signal;
  const queued: QueuedHandoffCheckpoint = { schemaVersion: 1, mode: 'manual', phase: 'queued', workflowId, executionId, revision: 2,
    graphHash: handoffGraphHash(graph), entryNodeId: 'entry', nodeId: 'review', edgeId: 'first', rootEnvelopeId: 'root',
    sourceStartedAt: when, updatedAt: when, envelope: { executionId, envelopeId: 'root', activationId: 'review-activation',
      sourceActivationId: 'entry-activation', handoffId: 'handoff', source: 'entry', portIndex: 0, content: 'private detail',
      contentType: 'text', eventTypeId: 'handoff', timestamp: when, sentAt: when, receivedAt: when } };

  const source = createTradewindRuntimeSource(dataDir);
  const inspect = () => source.inspect?.({ operationId: workflowId, runId: executionId });
  await writeHandoffCheckpoint(runDir, queued, signal);
  const waiting = await inspect();
  assert.equal(waiting?.status, 'waiting');
  assert.equal(waiting?.phase, 'checkpoint-recovery');
  assert.equal(waiting?.runId, executionId);
  assert.doesNotMatch(JSON.stringify(waiting), /private detail/);
  assert.equal(JSON.parse(await fs.readFile(metaFile, 'utf8')).status, 'crashed');

  await writeHandoffCheckpoint(runDir, { ...queued, phase: 'started', revision: 3, startedAt: when }, signal);
  const started = await inspect();
  assert.equal(started?.status, 'crashed');
  assert.equal(started?.errorCode, 'TRADEWIND_RECOVERY_STARTED');

  await writeHandoffCheckpoint(runDir, { ...queued, revision: 4 }, signal);
  await recordIndependentHandoffRound(runDir, { workflowId, executionId }, 'review', signal);
  const independent = await inspect();
  assert.equal(independent?.status, 'crashed');
  assert.equal(independent?.errorCode, 'TRADEWIND_RECOVERY_INDEPENDENT_NODE_ROUND');
});

function waitingGraph(): WorkflowGraph {
  const nodes = ['entry', 'human-gate', 'output'].map((type, index) => ({
    id: type, type, label: type, position: { x: index * 100, y: 0 }, config: {},
  }));
  return { nodes, edges: [
    { id: 'first', source: 'entry', sourcePort: 0, target: 'human-gate', targetPort: 0, kind: 'handoff' },
    { id: 'second', source: 'human-gate', sourcePort: 0, target: 'output', targetPort: 0, kind: 'handoff' },
  ] };
}

test('人工介入探针使用本次执行的节点标签，并保留定位身份', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tradewind-node-title-'));
  const workflowId = 'workflow-gates';
  t.after(async () => {
    if (getActiveTradewindOrchestrator({ dataDir, workflowId })?.isRunning()) {
      await stopActiveTradewindExecution({ dataDir, workflowId });
    }
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const graph = waitingGraph();
  const gate = graph.nodes.find(node => node.id === 'human-gate')!;
  gate.label = '发布资料审核';
  const store = createTradewindWorkflowStore(dataDir);
  await store.save({ workflowId, name: '发布流程', graph, expectedRevision: null });
  await startTradewindExecution({ dataDir, workflowId, graph, mode: 'manual',
    initialInput: '用于测试的信封', trigger: { source: 'user' } });
  const source = createTradewindRuntimeSource(dataDir, store);
  const readGate = async () => (await source.snapshots()).find(s => s.operationId === 'node:workflow-gates:human-gate');
  let waiting = await readGate();
  for (let attempt = 0; !waiting && attempt < 40; attempt++) { await wait(10); waiting = await readGate(); }
  assert.equal(waiting?.status, 'waiting');
  assert.equal(waiting?.phase, 'human-gate');
  assert.equal(waiting?.title, '发布资料审核');
  assert.equal(waiting?.parentOperationId, workflowId);
  assert.doesNotMatch(JSON.stringify(waiting), /用于测试的信封/);
});

test('真实执行终态 IO 失败经探针反馈同一错误身份而非成功或 running', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tradewind-inspect-io-'));
  t.after(async () => { await stopActiveTradewindExecution();
    await fs.rm(dataDir, { recursive: true, force: true }); });
  const workflowId = 'workflow-io';
  const graph = waitingGraph();
  const store = createTradewindWorkflowStore(dataDir);
  await store.save({ workflowId, name: '归档验收', graph, expectedRevision: null });
  const started = await startTradewindExecution({ dataDir, workflowId, graph,
    initialInput: '等待确认', mode: 'manual', trigger: { source: 'user' } });
  const orchestrator = getActiveTradewindOrchestrator();
  assert.ok(orchestrator);
  const meta = path.join(started.runDir, 'meta.json');
  await fs.rename(meta, path.join(started.runDir, 'saved-running.json'));
  await fs.mkdir(meta);
  await assert.rejects(stopActiveTradewindExecution(), error =>
    error instanceof FrameworkError && error.data.code === 'TRADEWIND_ARCHIVE_WRITE_FAILED');
  assert.equal(await orchestrator.whenSettled(), 'error');
  const source = createTradewindRuntimeSource(dataDir, store);
  const snapshot = await source.inspect?.({ operationId: workflowId, runId: started.executionId });
  assert.equal(snapshot?.status, 'failed');
  assert.equal(snapshot?.errorCode, 'TRADEWIND_ARCHIVE_WRITE_FAILED');
  assert.match(snapshot?.errorMessage ?? '', /终态记录未能保存/);
  assert.equal((await source.snapshots())[0]?.status, 'failed');
  await fs.rmdir(meta);
  await fs.rename(path.join(started.runDir, 'saved-running.json'), meta);
  await startTradewindExecution({ dataDir, workflowId, graph: waitingGraph(),
    initialInput: '第二个任务等待确认', mode: 'manual', trigger: { source: 'user' } });
  const departed = await source.inspect?.({ operationId: workflowId, runId: started.executionId });
  assert.equal(departed?.status, 'failed');
  assert.equal(departed?.errorCode, 'TRADEWIND_ARCHIVE_WRITE_FAILED');
  const records = createTradewindRecordPort(dataDir);
  const context = { actor: { type: 'human' as const, id: 'local' }, audience: 'human' as const,
    enabledFeatures: new Set(['tradewind' as const]), permissions: new Set(['observe' as const]),
    requestId: 'archive-io-check' };
  assert.equal((await records.list(context)).find(item => item.runId === started.executionId)?.status, 'failed');
  const detail = (await records.read(context, { operationId: workflowId, runId: started.executionId })) as {
    fact: { status: string; errorCode?: string } };
  assert.equal(detail.fact.status, 'failed');
  assert.equal(detail.fact.errorCode, 'TRADEWIND_ARCHIVE_WRITE_FAILED');
});
