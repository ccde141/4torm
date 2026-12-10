import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Fastify from 'fastify';
import { CollaborationRouter } from '../engine/collaboration/router.js';
import { createTradewindFeature } from '../modules/tradewind/public.js';
import { collaborationRoutes } from './collaboration.js';
import { installFrameworkErrorHandler } from './error-handler.js';
import { tradewindRoutes } from './tradewind.js';

const graph = {
  nodes: [{ id: 'entry', type: 'entry', label: '入口', position: { x: 0, y: 0 }, config: {} }],
  edges: [],
};

test('信风工作流定义的读写只经过中心接口', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tradewind-center-'));
  const app = Fastify();
  app.decorate('dataDir', dataDir); app.decorate('projectRoot', dataDir);
  installFrameworkErrorHandler(app);
  const router = new CollaborationRouter([createTradewindFeature({ dataDir }).module]);
  await app.register(collaborationRoutes, { prefix: '/api/collaboration', router });
  await app.register(tradewindRoutes, { prefix: '/api/tradewind', router });
  t.after(async () => { await app.close(); await fs.rm(dataDir, { recursive: true, force: true }); });

  const saved = await invoke(app, 'saveWorkflow', {
    workflowId: 'wf-1', name: '发布', graph, expectedRevision: null,
  });
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.json().saved, true);
  assert.equal(saved.json().workflowId, 'wf-1');
  assert.equal(saved.json().name, '发布');
  assert.match(saved.json().revision, /^[a-f0-9]{64}$/);
  const loaded = await invoke(app, 'loadWorkflow', { workflowId: 'wf-1' });
  assert.equal(loaded.statusCode, 200);
  assert.deepEqual(loaded.json().graph, graph);
  assert.deepEqual((await invoke(app, 'listWorkflowSummaries', {})).json().map(
    (item: { workflowId: string }) => item.workflowId,
  ), ['wf-1']);

  const profile = { id: 'p-1', name: '持续检查', cadence: { kind: 'relative', gapSec: 30 },
    overlap: 'skip', lapBound: null, carryOver: 'accumulate' };
  const empty = await invoke(app, 'readWorkflowProfileCatalog', { workflowId: 'wf-1' });
  assert.equal(empty.statusCode, 200);
  assert.deepEqual(empty.json().profiles, []);
  assert.equal((await invoke(app, 'saveWorkflowProfiles', {
    workflowId: 'wf-1', profiles: [profile],
  })).statusCode, 400);
  const created = await invoke(app, 'saveWorkflowProfiles', {
    workflowId: 'wf-1', profiles: [profile], expectedRevision: empty.json().revision,
  });
  assert.equal(created.statusCode, 200);
  assert.deepEqual((await invoke(app, 'loadWorkflowProfiles', { workflowId: 'wf-1' })).json(), [profile]);
  assert.equal((await invoke(app, 'deleteWorkflowProfile', {
    workflowId: 'wf-1', profileId: 'p-1',
  })).statusCode, 400);

  const agentProfile = { ...profile, id: 'p-2', name: 'Agent 新档案' };
  await router.invoke({ feature: 'tradewind', method: 'saveWorkflowProfile',
    input: { workflowId: 'wf-1', profile: agentProfile, expectedRevision: created.json().revision } }, {
    actor: { type: 'agent', id: 'coordinator', actingAs: 'human' }, audience: 'agent',
    enabledFeatures: new Set(['tradewind']), permissions: new Set(['design']), requestId: 'profile-cas',
  });
  const staleSave = await invoke(app, 'saveWorkflowProfiles', {
    workflowId: 'wf-1', profiles: [{ ...profile, name: '旧页面覆盖' }], expectedRevision: created.json().revision,
  });
  const staleDelete = await invoke(app, 'deleteWorkflowProfile', {
    workflowId: 'wf-1', profileId: 'p-1', expectedRevision: created.json().revision,
  });
  for (const result of [staleSave, staleDelete]) {
    assert.equal(result.statusCode, 409);
    assert.equal(result.json().errorCode, 'TRADEWIND_PROFILES_CONFLICT');
  }
  const latest = await invoke(app, 'readWorkflowProfileCatalog', { workflowId: 'wf-1' });
  assert.deepEqual(latest.json().profiles, [profile, agentProfile]);
  const removed = await invoke(app, 'deleteWorkflowProfile', {
    workflowId: 'wf-1', profileId: 'p-1', expectedRevision: latest.json().revision,
  });
  assert.equal(removed.statusCode, 200);
  assert.equal(removed.json().deleted, true);
  assert.equal(removed.json().profileId, 'p-1');
  const afterDelete = await invoke(app, 'readWorkflowProfileCatalog', { workflowId: 'wf-1' });
  assert.deepEqual(afterDelete.json().profiles, [agentProfile]);
  assert.equal(removed.json().revision, afterDelete.json().revision);

  assert.equal((await app.inject({ method: 'POST', url: '/api/tradewind/workflow/save',
    payload: { workflowId: 'wf-old', name: '旧入口', graph } })).statusCode, 404);
  assert.equal((await app.inject({ method: 'DELETE', url: '/api/tradewind/workflow/wf-1' })).statusCode, 404);
  assert.equal((await app.inject({ method: 'POST', url: '/api/tradewind/workflow/wf-1/profiles',
    payload: { profiles: [profile] } })).statusCode, 404);
  assert.equal((await app.inject({ method: 'DELETE',
    url: '/api/tradewind/workflow/wf-1/profiles/p-1' })).statusCode, 404);
  assert.equal((await app.inject('/api/tradewind/workflow/wf-1/profiles')).statusCode, 404);
  assert.equal((await app.inject('/api/tradewind/workflow/load/wf-1')).statusCode, 404);
  assert.equal((await app.inject('/api/tradewind/workflow/list')).statusCode, 404);

  const current = await invoke(app, 'loadWorkflow', { workflowId: 'wf-1' });
  const deleted = await invoke(app, 'deleteWorkflow', {
    workflowId: 'wf-1', expectedRevision: current.json().revision,
  });
  assert.deepEqual(deleted.json(), { deleted: true, workflowId: 'wf-1' });
  assert.equal((await invoke(app, 'loadWorkflow', { workflowId: 'wf-1' })).statusCode, 404);
});

function invoke(app: ReturnType<typeof Fastify>, method: string, input: unknown) {
  return app.inject({ method: 'POST', url: '/api/collaboration/invoke',
    payload: { feature: 'tradewind', method, input },
  });
}
