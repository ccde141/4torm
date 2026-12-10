import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createCycloneFeature, CYCLONE_DELEGATION_TARGET } from '../public.js';
import { AgentCollaborationGateway, type AgentCollaborationIdentity } from '../../../engine/collaboration/agent-gateway.js';
import { CollaborationRouter } from '../../../engine/collaboration/router.js';

test('气旋统筹指引按版本读全协作图、按来源维护上下文并核对管理授权', () => {
  const prompt = CYCLONE_DELEGATION_TARGET.instructions;
  assert.match(prompt, /legacy-full-mesh.*explicit.*revision.*seats \/ groups \/ relations.*expectedRevision/);
  assert.match(prompt, /view=seats、groups、relations.*nextCursor/);
  assert.match(prompt, /compact_collaboration_seat.*compact_collaboration_room.*scope=public.*scope=chair/);
  assert.match(prompt, /allowAdminister.*代答挂起、重置、退役/);
  assert.match(prompt, /代答前先读原问题并核对人类授权底线/);
});

test('气旋统筹沿用工作室组织与执行入口并保持资源边界', async t => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), '4torm-cyclone-coordinator-'));
  const feature = createCycloneFeature({ dataDir });
  t.after(async () => {
    await feature.shutdown();
    await rm(dataDir, { recursive: true, force: true });
  });

  const target = CYCLONE_DELEGATION_TARGET;
  const discovery = new Set<string>(target.organize.unscopedQueries);
  const create = target.organize.create;
  const workshop = { workshopId: 'workshop-a' };
  const methods = new Map(feature.module.manifest.methods.flatMap(method => method.agentTool ? [[method.agentTool.name, method]] : []));
  assert.deepEqual(new Set(target.actions), new Set(methods.keys()));
  assert.deepEqual(create.resourceId({ ...workshop, title: '协作工作室' }), 'workshop-a');
  assert.equal(create.resourceId({ id: 'workshop-a' }), undefined);
  assert.equal(target.resourceForAction(create.action), undefined);
  assert.equal(target.resourceForAction('delete_workshop'), undefined);

  for (const [tool, method] of methods) {
    if (discovery.has(tool)) {
      assert.equal(method.kind, 'query');
      assert.equal(method.permission, 'observe');
      assert.equal(target.resourceForAction(tool), undefined);
    } else if (tool !== create.action) {
      const resource = target.resourceForAction(tool);
      assert.equal(resource?.(workshop), workshop.workshopId, tool);
      assert.equal(resource?.({ workshopId: '../another-workshop' }), undefined, tool);
    }
    if (method.permission === 'execute') assert.equal(method.output.mode, 'operation', tool);
    assert.equal(new Set<string>(target.organize.interventions).has(tool), method.permission === 'intervene', tool);
  }

  const router = new CollaborationRouter([feature.module]);
  const gateway = new AgentCollaborationGateway(router, async () => ({ toolMode: 'all', tools: [] }), {
    features: ['cyclone'], availability: async () => 'unknown', tools: [],
    coordinatorActions: () => new Set(target.actions),
    coordinatorOrganization: () => target.organize,
    coordinatorResource: (_feature, tool) => target.resourceForAction(tool),
    async invoke() { throw new Error('The test calls only already-authorized operations'); },
  }, new Set(['cyclone']));
  const owner = { agentId: 'source-agent', sessionId: 'source-session' };
  const monsoon = { ...owner, role: 'monsoon' as const };
  const scope: { access: 'organize'; resourceId?: string } = { access: 'organize' };
  const creation = await gateway.delegationActions('cyclone', monsoon, scope, { allowCreate: true });
  assert.ok(creation.has(create.action));
  const identity: AgentCollaborationIdentity = {
    role: 'coordinator', agentId: 'coordinator:cyclone', coordinatorFeature: 'cyclone',
    delegationId: 'delegate-fixture', generation: 1, delegationOwner: owner, delegationScope: scope,
    delegationActions: [...creation],
    async assertCurrent() {},
    async reserveResourceCreation() { assert.equal(scope.resourceId, undefined); },
    async bindCreatedResource(resourceId) { scope.resourceId = resourceId; },
  };
  await gateway.invokeTool(create.action, { title: '授权空工作室' }, identity);
  assert.ok(scope.resourceId);
  const created = await feature.workshops.require(scope.resourceId);
  assert.equal(created.title, '授权空工作室');
  assert.deepEqual(created.seatIds, []);
  assert.deepEqual(created.roomIds, []);
  const bound = { workshopId: scope.resourceId };
  await gateway.invokeTool('rename_collaboration_workshop', { ...bound, title: '新工作室名称' }, identity);
  await assert.rejects(gateway.invokeTool('rename_collaboration_workshop',
    { workshopId: 'another-workshop', title: '越界' }, identity), /未启用/);
  await assert.rejects(gateway.invokeTool(create.action, { title: '不应重复新建' }, identity), /未启用/);
  await assert.rejects(gateway.invokeTool('rename_collaboration_workshop', { ...bound, title: '季风直写' }, monsoon), /仅可查询/);

  const known = { access: 'configure' as const, resourceId: bound.workshopId };
  const design = await gateway.delegationActions('cyclone', monsoon, known);
  const execution = await gateway.delegationActions('cyclone', monsoon, known, { allowExecution: true });
  const administration = await gateway.delegationActions('cyclone', monsoon, known, { allowAdminister: true });
  for (const tool of target.organize.interventions) {
    assert.ok(!design.has(tool), tool);
    assert.ok(execution.has(tool), tool);
    assert.ok(!administration.has(tool), tool);
  }
  for (const [tool, method] of methods) {
    if (method.permission !== 'administer') continue;
    assert.ok(!design.has(tool), tool);
    assert.ok(!execution.has(tool), tool);
    assert.ok(administration.has(tool), tool);
  }
  await assert.rejects(gateway.invokeTool('delete_collaboration_workshop', bound, identity), /未启用/);
  await gateway.invokeTool('delete_collaboration_workshop', bound, {
    ...identity, delegationScope: known, delegationActions: [...administration], delegationAdminister: true,
  });
  await assert.rejects(feature.workshops.require(bound.workshopId), /不存在/);
});
