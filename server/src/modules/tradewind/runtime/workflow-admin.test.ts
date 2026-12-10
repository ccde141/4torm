import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { FrameworkError } from '../../../engine/shared/framework-error.js';
import { resumeTradewindExecution, startTradewindExecution } from '../../../services/tradewind-execution.js';
import { createTradewindWorkflowAdmin } from './workflow-admin.js';
import { createTradewindWorkflowStore } from './workflow-store.js';
import { createTradewindWorkflowWrites } from './workflow-writes.js';

const graph = {
  nodes: [{ id: 'entry', type: 'entry', label: '入口', position: { x: 0, y: 0 }, config: {} }],
  edges: [],
};

test('工作流管理拒绝目录穿越且不在数据根外写文件', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tradewind-admin-'));
  try {
    const admin = createTradewindWorkflowAdmin(dataDir, { open: async () => {} });
    await assert.rejects(admin.save({ workflowId: '../escape', name: '越界', graph, expectedRevision: null }),
      errorCode('TRADEWIND_WORKFLOW_ID_INVALID'));
    await assert.rejects(fs.access(path.join(dataDir, '..', 'escape')));
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('工作流保存和删除由同一管理端口完成', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tradewind-admin-'));
  try {
    const admin = createTradewindWorkflowAdmin(dataDir, { open: async () => {} });
    const saved = await admin.save({ workflowId: 'wf-1', name: '发布', graph, expectedRevision: null });
    assert.deepEqual(saved, { saved: true, workflowId: 'wf-1', name: '发布', revision: saved.revision });
    const base = path.join(dataDir, 'tradewind', 'workflows', 'wf-1');
    const definition = JSON.parse(await fs.readFile(path.join(base, 'definition.json'), 'utf8'));
    assert.deepEqual(definition.graph, graph);
    assert.equal(definition.name, '发布');
    assert.equal(definition.schemaVersion, 1);
    assert.deepEqual(await admin.load('wf-1'), { ...definition, revision: saved.revision });
    assert.deepEqual(await admin.list(), [{
      workflowId: 'wf-1', name: '发布', nodeCount: 1, updatedAt: definition.updatedAt,
      revision: saved.revision,
    }]);
    await assert.rejects(fs.access(path.join(base, 'graph.json')));
    await assert.rejects(fs.access(path.join(base, 'meta.json')));
    assert.deepEqual(await admin.delete('wf-1', saved.revision), { deleted: true, workflowId: 'wf-1' });
    await assert.rejects(fs.access(base));
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('工作流删除和运行入口互斥，防止使用删除前的定义启动或恢复', { timeout: 5000 }, async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tradewind-admin-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const workflowId = 'wf-1';
  const store = createTradewindWorkflowStore(dataDir);
  const writes = createTradewindWorkflowWrites(store);
  const definitionRead = Promise.withResolvers<never>();
  const removing = Promise.withResolvers<void>();
  const finishRemove = Promise.withResolvers<void>();
  const admin = createTradewindWorkflowAdmin(dataDir, undefined, store, { ...writes,
    async remove(id, revision) {
      removing.resolve();
      await finishRemove.promise;
      return writes.remove(id, revision);
    },
  });
  const saved = await admin.save({ workflowId, name: '发布', graph, expectedRevision: null });
  const start = { dataDir, workflowId, trigger: { source: 'user' as const } };
  const starting = startTradewindExecution({ ...start, readDefinition: () => definitionRead.promise });
  const startResult = assert.rejects(starting, /未能读取定义/);
  try {
    await assert.rejects(admin.delete(workflowId, saved.revision), errorCode('TRADEWIND_WORKFLOW_RUNNING'));
  } finally {
    definitionRead.reject(new Error('未能读取定义'));
  }
  await startResult;
  assert.equal((await admin.load(workflowId)).revision, saved.revision);

  const deleting = admin.delete(workflowId, saved.revision);
  await removing.promise;
  try {
    await assert.rejects(startTradewindExecution({ ...start, graph }), errorCode('TRADEWIND_WORKFLOW_DELETING'));
    await assert.rejects(resumeTradewindExecution({ dataDir, workflowId, executionId: 'archived',
      expectedCheckpointRevision: 1 }), errorCode('TRADEWIND_WORKFLOW_DELETING'));
  } finally {
    finishRemove.resolve();
  }
  assert.deepEqual(await deleting, { deleted: true, workflowId });
  await assert.rejects(admin.load(workflowId), errorCode('TRADEWIND_WORKFLOW_NOT_FOUND'));
});

test('管理入口对损坏工作流的精确读写仍报告错误', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tradewind-admin-'));
  try {
    const base = path.join(dataDir, 'tradewind', 'workflows', 'broken');
    await fs.mkdir(base, { recursive: true });
    await fs.writeFile(path.join(base, 'definition.json'), '{broken');
    const admin = createTradewindWorkflowAdmin(dataDir, { open: async () => {} });
    await assert.rejects(admin.load('broken'), errorCode('TRADEWIND_WORKFLOW_DATA_INVALID'));
    await assert.rejects(admin.save({ workflowId: 'broken', name: '误覆盖', graph,
      expectedRevision: null }), errorCode('TRADEWIND_WORKFLOW_DATA_INVALID'));
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('循环档案损坏时不伪装成空列表', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tradewind-admin-'));
  try {
    const admin = createTradewindWorkflowAdmin(dataDir, { open: async () => {} });
    await admin.save({ workflowId: 'wf-1', name: '发布', graph, expectedRevision: null });
    await fs.writeFile(path.join(dataDir, 'tradewind', 'workflows', 'wf-1', 'profiles.json'), '{}');
    await assert.rejects(admin.loadProfiles('wf-1'), errorCode('TRADEWIND_PROFILES_READ_FAILED'));
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

function errorCode(code: string): (error: unknown) => boolean {
  return error => error instanceof FrameworkError && error.data.code === code;
}
