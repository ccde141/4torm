import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { agentRegistryFile, tideRuntimeDir, tradewindRunDir } from './data-paths.js';
import { recoverStartupState, StartupRecoveryDiagnostics } from './startup-recovery.js';
import { createTideFeature } from '../modules/tide/public.js';
import { createDispatch, loadDispatch, updateDispatch } from '../engine/cyclone/dispatch-store.js';
import { createWorkshop } from '../engine/cyclone/workshop-store.js';
import { drainCycloneDispatches } from '../engine/cyclone/dispatch-queue.js';

test('启动恢复释放 Agent 残留锁并标记 Tradewind 运行记录为 crashed', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-startup-recovery-'));
  const dataDir = path.join(root, 'data');
  const registryFile = agentRegistryFile(dataDir);
  const runDir = tradewindRunDir(dataDir, 'wf-1', 'run-1');
  await fs.mkdir(path.dirname(registryFile), { recursive: true });
  await fs.mkdir(runDir, { recursive: true });
  await fs.writeFile(registryFile, JSON.stringify({
    agentA: { busy: true, status: 'tradewind' },
    agentB: { busy: false, status: 'offline' },
  }));
  await fs.writeFile(path.join(runDir, 'meta.json'), JSON.stringify({
    executionId: 'run-1',
    workflowId: 'wf-1',
    startTime: '2026-01-01T00:00:00.000Z',
    status: 'running',
  }));
  const sessionsDir = path.join(dataDir, 'agents', 'agentA', 'sessions');
  const workspaceDir = path.join(dataDir, 'agents', 'agentA', '.workspace');
  await fs.mkdir(sessionsDir, { recursive: true });
  await fs.mkdir(workspaceDir, { recursive: true });
  const atomicTemp = path.join(sessionsDir, 'session.json.4321.123e4567-e89b-42d3-a456-426614174000.tmp');
  const storageTemp = path.join(sessionsDir, 'session.json.4321.1760000000000.abc123.tmp');
  const legacyTaskboardTemp = path.join(sessionsDir, 'session.taskboard.json.tmp');
  const ordinaryTemp = path.join(sessionsDir, 'notes.tmp');
  const currentTemp = path.join(sessionsDir, `active.json.${process.pid}.123e4567-e89b-42d3-a456-426614174000.tmp`);
  const workspaceTemp = path.join(workspaceDir, 'draft.json.4321.123e4567-e89b-42d3-a456-426614174000.tmp');
  await Promise.all([
    fs.writeFile(atomicTemp, 'partial'),
    fs.writeFile(storageTemp, 'partial'),
    fs.writeFile(legacyTaskboardTemp, 'partial'),
    fs.writeFile(ordinaryTemp, 'keep'),
    fs.writeFile(currentTemp, 'keep'),
    fs.writeFile(workspaceTemp, 'keep'),
  ]);

  const result = await recoverFixture(dataDir);

  assert.equal(result.crashedRuns, 1);
  assert.equal(result.removedTempFiles, 3);
  assert.deepEqual(result.releasedAgents, [
    'agentA (busy)',
    'agentA (status:tradewind→idle)',
  ]);
  const registry = JSON.parse(await fs.readFile(registryFile, 'utf8'));
  assert.equal(registry.agentA.busy, false);
  assert.equal(registry.agentA.status, 'idle');
  assert.equal(registry.agentB.status, 'offline');
  const meta = JSON.parse(await fs.readFile(path.join(runDir, 'meta.json'), 'utf8'));
  assert.equal(meta.status, 'crashed');
  assert.equal(typeof meta.endTime, 'string');
  await Promise.all([
    assert.rejects(fs.access(atomicTemp)),
    assert.rejects(fs.access(storageTemp)),
    assert.rejects(fs.access(legacyTaskboardTemp)),
  ]);
  assert.equal(await fs.readFile(ordinaryTemp, 'utf8'), 'keep');
  assert.equal(await fs.readFile(currentTemp, 'utf8'), 'keep');
  assert.equal(await fs.readFile(workspaceTemp, 'utf8'), 'keep');
});

test('启动报告不可用的目录，同时完成独立功能区的恢复', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-startup-partial-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const tideRuntime = tideRuntimeDir(dataDir);
  await fs.mkdir(path.dirname(tideRuntime), { recursive: true });
  await fs.writeFile(tideRuntime, '已有文件占用目录位置');
  const runDir = tradewindRunDir(dataDir, 'wf-a', 'run-a');
  await fs.mkdir(runDir, { recursive: true });
  const archive = path.join(runDir, 'meta.json');
  await fs.writeFile(archive, JSON.stringify({ executionId: 'run-a', workflowId: 'wf-a',
    startTime: '2026-01-01T00:00:00.000Z', status: 'running' }));
  const diagnostics = new StartupRecoveryDiagnostics();
  diagnostics.recordIssues('monsoon-runs', [{ code: 'MONSOON_RUN_RECORD_CORRUPT', file: 'private.json' }]);
  const registry = agentRegistryFile(dataDir);
  await fs.mkdir(path.dirname(registry), { recursive: true });
  await fs.writeFile(registry, '{invalid');

  const result = await recoverFixture(dataDir, diagnostics);

  assert.equal(result.crashedRuns, 1);
  assert.equal(JSON.parse(await fs.readFile(archive, 'utf8')).status, 'crashed');
  assert.equal(await fs.readFile(tideRuntime, 'utf8'), '已有文件占用目录位置');
  assert.equal(await fs.readFile(registry, 'utf8'), '{invalid');
  assert.equal(diagnostics.failed('tide-runs'), true);
  assert.equal(diagnostics.failed('monsoon-runs'), false);
  const health = diagnostics.health();
  assert.equal(health.status, 'degraded');
  assert.equal(health.recovery?.find(entry => entry.scope === 'tide-runs')?.status, 'unavailable');
  assert.equal(health.recovery?.find(entry => entry.scope === 'monsoon-runs')?.status, 'partial');
  assert.deepEqual(health.recovery?.find(entry => entry.scope === 'agent-locks')?.codes, ['AGENT_LOCK_REGISTRY_CORRUPT']);
  assert.ok(!JSON.stringify(health).includes('private.json'));
});

test('启动恢复将中断的气旋派发标为失败且不自动重试', async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-startup-recovery-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const workshop = await createWorkshop(dataDir, { title: '恢复测试' });
  const dispatch = await createDispatch(dataDir, {
    workshopId: workshop.id,
    sourceRoomId: 'room-a',
    sourceSeatId: 'seat-a',
    sourceSeatTitle: '调度',
    sourceTurnId: 'turn-a',
    sourceRoundSeq: 1,
    dispatchOrder: 0,
    targetSeatId: 'seat-b',
    targetSeatTitle: '执行',
    task: '处理中断任务',
  });
  await updateDispatch(dataDir, workshop.id, dispatch.id, { status: 'running' });

  const result = await recoverFixture(dataDir);
  const recovered = await loadDispatch(dataDir, workshop.id, dispatch.id);

  assert.equal(result.failedCycloneDispatches, 1);
  assert.equal(recovered?.status, 'failed');
  assert.match(recovered?.error || '', /未自动重试/);
});

test('启动自愈阶段不在运行依赖就绪前消费排队派发', async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-startup-recovery-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const workshop = await createWorkshop(dataDir, { title: '恢复测试' });
  const queued = await createDispatch(dataDir, {
    workshopId: workshop.id, sourceRoomId: 'room-a', sourceSeatId: 'seat-a',
    sourceSeatTitle: '调度', sourceTurnId: 'turn-a', sourceRoundSeq: 1,
    dispatchOrder: 0, targetSeatId: 'missing-seat', targetSeatTitle: '执行', task: '等待启动',
  });

  await recoverFixture(dataDir);
  await drainCycloneDispatches();
  const recovered = await loadDispatch(dataDir, workshop.id, queued.id);

  assert.equal(recovered?.status, 'queued');
});

test('启动恢复将未完成的潮汐运行标记为 crashed', async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-startup-recovery-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  await writeTideState(dataDir, 'task-running', 'running');
  await writeTideState(dataDir, 'task-queued', 'queued');

  const result = await recoverFixture(dataDir);

  assert.equal(result.crashedTideRuns, 2);
  assert.equal((await readTideState(dataDir, 'task-running')).status, 'crashed');
  assert.equal((await readTideState(dataDir, 'task-queued')).status, 'crashed');
});

function recoverFixture(dataDir: string, diagnostics?: StartupRecoveryDiagnostics) {
  const tide = createTideFeature({ dataDir });
  return recoverStartupState(dataDir, {
    recoverDeletions: () => tide.tasks.recoverDeletions(),
    recoverRuns: () => tide.runStates.recoverCrashed(),
  }, diagnostics);
}

async function writeTideState(
  dataDir: string, taskId: string, status: 'queued' | 'running',
): Promise<void> {
  const file = tideStateFile(dataDir, taskId);
  const now = new Date().toISOString();
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify({
    schemaVersion: 1, taskId, runId: `run-${taskId}`, trigger: 'manual',
    status, createdAt: now, updatedAt: now,
  }), 'utf8');
}

async function readTideState(dataDir: string, taskId: string): Promise<{ status: string }> {
  return JSON.parse(await fs.readFile(tideStateFile(dataDir, taskId), 'utf8'));
}

function tideStateFile(dataDir: string, taskId: string): string {
  const name = createHash('sha256').update(taskId).digest('hex');
  return path.join(dataDir, 'tide', 'runtime', `${name}.json`);
}
