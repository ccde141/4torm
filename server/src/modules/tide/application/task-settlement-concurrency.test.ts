import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SessionRunner } from '../../../engine/conversation/session-runner.js';
import { agentRegistryFile, tideRunsDir, tideTasksFile } from '../../../services/data-paths.js';
import { createTideFeature } from '../api/factory.js';
import type { TideTask } from '../domain/task.js';
import { FileTideTaskRepository } from '../infrastructure/task-repository.js';
import { FileTideRunRepository } from '../infrastructure/run-repository.js';
import { runTideTask } from '../runtime/runner.js';
import { TideRunControl } from '../runtime/run-control.js';
import { readTideSession } from '../sessions/session-store.js';

for (const scenario of ['结算落盘失败', '结算落盘但结果未知', '历史及结算均落盘失败', '最后一轮只丢历史落盘']) {
  test(`交付成功后${scenario}，重启补结算且不重跑、不重复扣减`, async t => {
    const writeCommitted = scenario === '结算落盘但结果未知';
    const archiveOnly = scenario === '最后一轮只丢历史落盘';
    let archiveUnavailable = archiveOnly || scenario === '历史及结算均落盘失败';
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-tide-settlement-'));
    t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
    const registry = agentRegistryFile(dataDir);
    await fs.mkdir(path.dirname(registry), { recursive: true });
    await fs.writeFile(registry, JSON.stringify({ worker: { id: 'worker', name: 'Worker',
      model: 'test:local', config: { tools: ['no-network-test'], toolMode: 'selected' } } }));
    const feature = createTideFeature({ dataDir });
    const repository = new FileTideTaskRepository(dataDir);
    const runs = new FileTideRunRepository(dataDir);
    const task = await feature.tasks.create({ name: '结算', agentId: 'worker',
      schedule: 'every 5m', prompt: '检查', repeatCount: writeCommitted ? 2 : 1, windowN: 4 });
    await repository.upsert({ ...task, nextRun: new Date(0).toISOString() });
    let executions = 0;
    t.mock.method(SessionRunner.prototype, 'chat', async () => {
      executions += 1;
      return { content: '检查完成', rawContent: '检查完成' };
    });
    const rename = fs.rename.bind(fs);
    let thrown = false;
    t.mock.method(fs, 'rename', async (source, target) => {
      if (archiveUnavailable && path.dirname(String(target)) === tideRunsDir(dataDir, task.id)) {
        throw new Error('simulated archive commit failure');
      }
      if (!archiveOnly && target === tideTasksFile(dataDir) && executions > 0 && !thrown) {
        thrown = true;
        if (writeCommitted) await rename(source, target);
        throw new Error('simulated schedule commit failure');
      }
      await rename(source, target);
    });

    const runId = await feature.scheduler.runScheduled(task.id);
    await feature.scheduler.drain();
    assert.equal(thrown, !archiveOnly);
    assert.equal((await feature.runStates.getRun(task.id, runId))?.status, 'completed');
    const initialRecord = await runs.get(task.id, runId);
    assert.equal(initialRecord?.status, archiveUnavailable ? undefined : 'success');
    const detail = await feature.tasks.detail(task.id);
    assert.equal(Object.hasOwn(detail.runState!, 'pendingOutcome'), false);
    if (archiveOnly) assert.equal(detail.task.repeatCount, 0);
    assert.deepEqual(detail.recent.map(record => record.runId), [runId]);
    assert.deepEqual((await feature.tasks.listRuns(task.id, 1)).map(record => record.runId), [runId]);

    archiveUnavailable = false;
    const restarted = createTideFeature({ dataDir });
    await restarted.scheduler.recoverRuns();
    await restarted.scheduler.recoverRuns();
    const delivered = await runs.get(task.id, runId);
    assert.equal(delivered?.status, 'success');
    assert.equal((await restarted.runStates.getRun(task.id, runId))?.pendingOutcome, undefined);
    assert.ok((await readTideSession(dataDir, 'worker', delivered!.sessionId))?.messages
      .some(message => message.content === '检查完成'));
    const recovered = await repository.get(task.id);
    assert.equal(recovered?.repeatCount, writeCommitted ? 1 : 0);
    assert.equal(recovered?.targetSessionId, delivered?.sessionId);
    assert.equal(recovered?.consecutiveErrors, 0);
    await assert.rejects(restarted.scheduler.runScheduled(task.id),
      (error: unknown) => (error as { data?: { code?: string } }).data?.code === 'TIDE_TASK_NOT_DUE');
    assert.equal(executions, 1);
    assert.equal((await runs.list(task.id, 10)).length, 1);
    assert.deepEqual((await restarted.tasks.listRuns(task.id, 1)).map(record => record.runId), [runId]);
  });
}

test('暂停时手动交付未能结算，随后启用仍保留下一次有限执行', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-tide-settlement-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const registry = agentRegistryFile(dataDir);
  await fs.mkdir(path.dirname(registry), { recursive: true });
  await fs.writeFile(registry, JSON.stringify({ worker: { id: 'worker', name: 'Worker',
    model: 'test:local', config: { tools: ['no-network-test'], toolMode: 'selected' } } }));
  const feature = createTideFeature({ dataDir });
  const task = await feature.tasks.create({ name: '暂停后手动检查', agentId: 'worker',
    schedule: 'every 5m', prompt: '检查', repeatCount: 1, windowN: 4 }, { enabled: false });
  let modelReturned = false;
  t.mock.method(SessionRunner.prototype, 'chat', async () => {
    modelReturned = true;
    return { content: '人工触发完成', rawContent: '人工触发完成' };
  });
  const rename = fs.rename.bind(fs);
  let thrown = false;
  t.mock.method(fs, 'rename', async (source, target) => {
    if (target === tideTasksFile(dataDir) && modelReturned && !thrown) {
      thrown = true;
      throw new Error('simulated schedule commit failure');
    }
    await rename(source, target);
  });
  const runId = await feature.tasks.runNow(task.id);
  await feature.scheduler.drain();
  assert.equal(thrown, true);
  assert.equal((await feature.runStates.getRun(task.id, runId))?.status, 'completed');

  const enabled = await feature.tasks.setEnabled(task.id, true);
  const restarted = createTideFeature({ dataDir });
  await restarted.scheduler.recoverRuns();
  const recovered = (await restarted.tasks.detail(task.id)).task;
  assert.equal(recovered.enabled, true);
  assert.equal(recovered.repeatCount, 1);
  assert.ok(enabled.nextRun);
  assert.equal(recovered.nextRun, enabled.nextRun);
  assert.ok(recovered.targetSessionId);
});

for (const aborted of [false, true]) {
  test(`${aborted ? '主动中止' : '成功'}收尾与暂停并发时，不恢复旧启用状态且保留本轮结算信息`, async t => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-tide-settlement-'));
    t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
    const registry = agentRegistryFile(dataDir);
    await fs.mkdir(path.dirname(registry), { recursive: true });
    await fs.writeFile(registry, JSON.stringify({ worker: { id: 'worker', name: 'Worker',
      model: 'test:local', config: { tools: ['no-network-test'], toolMode: 'selected' } } }));
    const task: TideTask = { id: 'settlement', name: '结算回归', agentId: 'worker',
      schedule: 'daily 08:00', prompt: '检查', repeatCount: 5, pushMode: 'accumulate',
      windowN: 4, selfLoop: false, consecutiveErrors: 2, enabled: true,
      createdAt: new Date().toISOString() };
    const repository = new FileTideTaskRepository(dataDir);
    const runs = new FileTideRunRepository(dataDir);
    const feature = createTideFeature({ dataDir });
    await repository.upsert(task);
    const reading = deferred();
    const releaseRead = deferred();
    const pauseQueued = deferred();
    const control = new TideRunControl(task.id, 'settlement-run');
    let modelReturned = false;
    let held = false;
    const read = fs.readFile.bind(fs);
    t.mock.method(fs, 'readFile', async (...args: Parameters<typeof fs.readFile>) => {
      const contents = await read(...args);
      if (args[0] === tideTasksFile(dataDir) && modelReturned && !held) {
        held = true; reading.resolve(); await releaseRead.promise;
      }
      return contents;
    });
    const mutate = FileTideTaskRepository.prototype.mutate;
    t.mock.method(FileTideTaskRepository.prototype, 'mutate', function(
      this: FileTideTaskRepository, ...args: Parameters<typeof mutate>
    ) {
      const result = mutate.apply(this, args);
      if (this !== repository) pauseQueued.resolve();
      return result;
    });
    t.mock.method(SessionRunner.prototype, 'chat', async () => {
      modelReturned = true;
      if (aborted) { control.abort(); control.signal.throwIfAborted(); }
      return { content: '检查完成', rawContent: '检查完成' };
    });
    const execution = runTideTask({ dataDir, tasks: repository, runs, runControl: control },
      task, false, control.runId);
    await reading.promise;
    const paused = feature.tasks.setEnabled(task.id, false);
    await pauseQueued.promise;
    releaseRead.resolve();
    const [record] = await Promise.all([execution, paused]);
    const stored = await repository.get(task.id);
    assert.equal(record.status, aborted ? 'aborted' : 'success');
    assert.equal(stored?.enabled, false);
    assert.ok(stored?.lastRun);
    assert.equal(stored.schedule, 'daily 08:00');
    assert.equal(stored.agentId, 'worker');
    assert.equal(stored.repeatCount, aborted ? 5 : 4);
    assert.equal(stored.consecutiveErrors, aborted ? 2 : 0);
    if (!aborted) assert.equal(stored.targetSessionId, record.sessionId);
  });
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
