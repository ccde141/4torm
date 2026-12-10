import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { CollaborationArtifactReceipt } from '../engine/collaboration/artifact-receipts.js';
import { AgentToolOutput, COLLABORATION_PERMISSIONS, type OperationIdentity } from '../engine/collaboration/contracts.js';
import { CollaborationReceiptStore, type CollaborationReceipt } from '../engine/collaboration/receipts.js';
import { CollaborationRouter } from '../engine/collaboration/router.js';
import { AgentCollaborationTools } from '../engine/conversation/agent-collaboration-tools.js';
import type { DelegationHandoff, DelegationRecord } from '../engine/delegation/public.js';
import { FrameworkError } from '../engine/shared/framework-error.js';
import { createCycloneFeature, CYCLONE_DELEGATION_TARGET, cycloneOperationId } from '../modules/cyclone/public.js';
import { createTradewindDelegationTarget, createTradewindFeature, TRADEWIND_DELEGATION_RECEIVER } from '../modules/tradewind/public.js';
import { frameworkCapabilityToolName } from '../shared/framework-capability.js';
import { agentRegistryFile, providersFile } from './data-paths.js';
import { createFeatureDelegationRuntime } from './feature-delegation.js';
import { stopActiveTradewindExecution } from './tradewind-execution.js';

const owner = { agentId: 'monsoon-test', sessionId: 'source-session' };
const identity = { ...owner, role: 'monsoon' as const };
const otherSession = { ...identity, sessionId: 'other-session' };
const savedEntrySeed = 'Saved workflow seed';

test('a scoped Cyclone structure reaches a real Tradewind workflow exactly once', { timeout: 15_000 }, async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-real-handoff-'));
  const cyclone = createCycloneFeature({ dataDir });
  const tradewind = createTradewindFeature({ dataDir });
  const router = new CollaborationRouter([cyclone.module, tradewind.module]);
  const nativeCyclone = router.listAgentTools().filter(binding => binding.feature === 'cyclone');
  const cycloneQueries = nativeCyclone.filter(({ feature, method }) => {
    const access = router.agentAccess(feature, method);
    return access.kind === 'query' && access.permission === 'observe';
  }).map(binding => binding.definition.name);
  const runtimes: ReturnType<typeof createFeatureDelegationRuntime>[] = [];
  const launch = () => {
    const next = createFeatureDelegationRuntime(dataDir, router,
      [CYCLONE_DELEGATION_TARGET, createTradewindDelegationTarget(dataDir)], [TRADEWIND_DELEGATION_RECEIVER]);
    runtimes.push(next);
    return next;
  };
  t.after(async () => {
    for (const runtime of runtimes) await runtime.dispose();
    await stopActiveTradewindExecution({ dataDir });
    await cyclone.shutdown();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const workshop = await cyclone.workshops.create({ title: 'Source workshop' });
  const unapproved = await cyclone.workshops.create({ title: 'Out-of-scope workshop' });
  const provider = await startScopedReadProvider(workshop.id, unapproved.id, cycloneQueries);
  t.after(provider.close);

  const agentConfig = (tools?: string[]) => ({ [owner.agentId]: { model: 'fixture:model',
    ...(tools ? { config: { toolMode: 'selected', tools } } : {}) } });
  const registry = agentRegistryFile(dataDir);
  await writeFixture(registry, agentConfig());
  await writeFixture(providersFile(dataDir), { providers: [{ id: 'fixture', baseUrl: provider.url, models: ['model'] }] });
  const seat = await cyclone.workshops.addSeat({ workshopId: workshop.id, agentId: owner.agentId, title: 'Reviewer' });
  const organization = (expectedRevision: number, title: string) => ({ expectedRevision,
    groups: [{ id: 'review', title, seatIds: [seat.id], position: { x: 12, y: 34 } }], externalRelations: [] });
  const firstOrganization = await cyclone.workshops.saveOrganization(workshop.id, organization(0, 'Original review group'));

  let runtime = launch();
  const invoke = async (name: string, input: unknown, actor = identity) => {
    const result = await runtime.gateway.invokeTool(name, input, actor);
    return result instanceof AgentToolOutput ? result.value : result;
  };
  const cycloneGroup = frameworkCapabilityToolName('cyclone');
  const updateStructure = 'update_collaboration_structure';
  const human = (method: string, input: unknown) => router.invoke({ feature: 'tradewind', method, input }, {
    actor: { type: 'human', id: 'fixture-user', actingAs: 'human' }, audience: 'human',
    enabledFeatures: new Set(['tradewind']), permissions: new Set(COLLABORATION_PERMISSIONS), requestId: 'fixture-human',
  });
  async function assertObservationOnly(canDelegate: boolean) {
    const currentTools = await runtime.gateway.tools(identity);
    const start = currentTools.find(tool => tool.name === 'start_delegation');
    const targets = start?.parameters.properties?.feature as { enum?: string[] } | undefined;
    assert.deepEqual(currentTools.filter(tool => tool.frameworkCapability?.id === 'cyclone').map(tool => tool.name), cycloneQueries);
    assert.equal(targets?.enum?.includes('cyclone') ?? false, canDelegate);
    assert.ok(currentTools.every(tool => tool.name !== 'start_workflow'));
    const guide = await runtime.gateway.guideCatalog(identity);
    assert.deepEqual(guide.observationOnlyFeatures, ['cyclone', 'tradewind']);
    assert.deepEqual(guide.catalog.filter(tool => tool.frameworkCapability?.id === 'cyclone').map(tool => tool.name), cycloneQueries);
    assert.match(currentTools.find(tool => tool.frameworkCapability?.id === 'cyclone')!.frameworkCapability!.route, /只读/);
    assert.equal(await runtime.gateway.canUseFeatureAction('cyclone', updateStructure, identity), false);
    assert.equal(await runtime.gateway.canUseFeatureAction('cyclone', 'read_collaboration_structure', identity), true);
    const frozen = (error: unknown) => error instanceof FrameworkError && error.data.code === 'MONSOON_FEATURE_OBSERVATION_ONLY';
    await assert.rejects(invoke('start_workflow', {}, identity), frozen);
    await assert.rejects(invoke(updateStructure, { workshopId: workshop.id }), frozen);
    await assert.rejects(runtime.gateway.invoke({ feature: 'cyclone', method: 'updateCollaborationStructure',
      input: { workshopId: workshop.id } }, identity), frozen);
    const compact = await AgentCollaborationTools.load(identity, [], {
      list: actor => runtime.gateway.tools(actor),
      invoke: (tool, input, actor) => runtime.gateway.invokeTool(tool, input, actor),
    });
    await assert.rejects(compact.call(cycloneGroup, { action: updateStructure, input: { workshopId: workshop.id } }), /ACTION_UNAVAILABLE/);
    const read = await compact.call(cycloneGroup, { action: 'read_collaboration_structure', input: { workshopId: workshop.id } });
    assert.equal(JSON.parse(read.result).revision, firstOrganization.revision);
  }
  assert.ok(nativeCyclone.some(binding => binding.definition.name === updateStructure));
  assert.ok(runtime.gateway.catalog().some(tool => tool.name === updateStructure));
  await assertObservationOnly(true);
  const workflowId = 'wf-handoff-fixture';
  const graph = {
    orchestration: 'strict',
    nodes: [
      { id: 'entry', type: 'entry', label: 'Input', position: { x: 0, y: 0 }, config: { initialEnvelope: savedEntrySeed } },
      { id: 'output', type: 'output', label: 'Output', position: { x: 200, y: 0 }, config: {} },
    ],
    edges: [{ id: 'entry-to-output', source: 'entry', target: 'output', sourcePort: 0, targetPort: 0, kind: 'handoff' }],
  };
  const workflowName = 'Consume a verified artifact';
  const invalidWorkflow = await human('saveWorkflow', { workflowId, name: workflowName, expectedRevision: null,
    graph: { ...graph, edges: [] } }) as { revision: string };
  await assert.rejects(runtime.gateway.dispatchFor(owner, 'tradewind', 'start_workflow',
    { workflowId: 'wf-other' }, workflowId), /未启用/);
  await runtime.settings.bind('cyclone', 'fixture:model');
  const coordinator = await runtime.settings.resolve('cyclone');
  assert.ok(coordinator.key);
  await assertObservationOnly(true);
  runtime.settings.observe('cyclone', coordinator.key, 'offline');
  await assertObservationOnly(false);
  runtime.settings.observe('cyclone', coordinator.key, 'online');
  await assertObservationOnly(true);
  const request = { feature: 'cyclone', objective: 'Inspect this one organization and prepare it for verification',
    access: 'inspect', resourceId: workshop.id, requestId: 'scoped-inspection' };
  const created = await invoke('start_delegation', request) as { id: string; revision: number };
  const delegationId = created.id;
  const ready = async (afterRevision: number): Promise<DelegationRecord> => {
    const result = await runtime.engine.wait(owner, created.id, { afterRevision, timeoutMs: 3000 });
    provider.assertHealthy();
    assert.equal(result.wake, true);
    assert.equal(result.record.status, 'delivery', result.record.reports.at(-1)?.text);
    return result.record;
  };
  const first = await ready(created.revision);
  assert.equal(first.access, 'inspect');
  assert.equal(first.resourceId, workshop.id);
  assert.ok(first.actions?.includes('read_collaboration_structure'));
  assert.ok(first.actions?.every(action => cycloneQueries.includes(action)));
  assert.deepEqual(provider.checkedRevisions, [firstOrganization.revision]);
  assert.equal(provider.deniedOtherWorkshop(), true);
  await assert.rejects(invoke('start_delegation', { ...request, resourceId: unapproved.id }), /权限范围/);

  const stale = await invoke('prepare_delegation_artifact', { delegationId, revision: firstOrganization.revision }) as CollaborationArtifactReceipt;
  assert.equal(stale.feature, 'cyclone');
  assert.equal(stale.artifact.artifactId, workshop.id);
  const current = await cyclone.workshops.saveOrganization(workshop.id, organization(firstOrganization.revision, 'Current verification group'));
  const handoff = { delegationId, handoffId: 'cyclone-to-tradewind', targetFeature: 'tradewind', targetResourceId: workflowId };
  await assert.rejects(invoke('handoff_delegation', { ...handoff, receiptId: stale.id }), /版本已变化/);
  assert.deepEqual((await runtime.engine.inspect(owner, delegationId)).handoffs, []);

  const newInstruction = await invoke('instruct_delegation', { delegationId, text: 'Reinspect the new organization version.' }) as { revision: number };
  const updated = await ready(newInstruction.revision);
  assert.deepEqual(provider.checkedRevisions, [firstOrganization.revision, current.revision]);
  await runtime.monsoon.acknowledge(owner, delegationId, updated.reports.at(-1)!.wakeRevision!);
  const artifactReceipt = await invoke('prepare_delegation_artifact', { delegationId, revision: current.revision }) as CollaborationArtifactReceipt;
  const payload = { ...handoff, receiptId: artifactReceipt.id };
  await assert.rejects(invoke('handoff_delegation', payload, otherSession), /找不到委托/);
  await writeFixture(registry, agentConfig([frameworkCapabilityToolName('cyclone')]));
  await assert.rejects(invoke('handoff_delegation', payload), /没有目标区的执行授权/);
  await writeFixture(registry, agentConfig(['start_workflow']));
  await assert.rejects(invoke('handoff_delegation', payload), /没有此来源资源的当前读取授权/);
  await writeFixture(registry, agentConfig([
    'read_collaboration_structure', 'start_workflow', 'read_workflow_run_archive', 'list_workflow_runs', 'wait_operation',
  ]));

  const rejection = await invoke('handoff_delegation', payload) as DelegationHandoff;
  assert.equal(rejection.status, 'failed', rejection.message);
  assert.equal(rejection.startRejectionCode, 'TRADEWIND_GRAPH_INVALID');
  assert.match(rejection.message ?? '', /无任何上游连线/);
  assert.equal(rejection.source.receiptId, artifactReceipt.id);
  assert.equal(rejection.operation, undefined);
  assert.equal(rejection.receiptId, undefined);
  const invalidRuns = await invoke('list_workflow_runs', { workflowId }) as { items: { executionId: string }[] };
  assert.deepEqual(invalidRuns.items, []);
  await assert.rejects(invoke('accept_delegation', { delegationId }), /尚未成功结算/);
  const rejected = await ready(updated.revision);
  const rejectionReport = rejected.reports.at(-1)!;
  assert.equal(rejectionReport.kind, 'failure');
  assert.equal(rejectionReport.text, rejection.message);
  assert.deepEqual(rejectionReport.receiptIds, []);
  await runtime.monsoon.acknowledge(owner, delegationId, rejectionReport.wakeRevision!);
  await runtime.dispose();
  runtime = launch();
  await runtime.restoreOperations();
  const [restoredRejection] = (await runtime.engine.inspect(owner, delegationId)).handoffs;
  assert.equal(restoredRejection.revision, rejection.revision);
  assert.equal(restoredRejection.message, rejection.message);
  const inspection = await invoke('inspect_delegation', { delegationId }) as { handoffs: { startRejectionCode?: string }[] };
  assert.equal(inspection.handoffs[0].startRejectionCode, rejection.startRejectionCode);
  await assert.rejects(invoke('handoff_delegation', { ...payload, handoffId: 'different-key' }), /请沿原标识/);
  await assert.rejects(invoke('handoff_delegation', { ...payload, receiptId: stale.id }), /绑定其他来源或目标/);
  const busyGraph = {
    ...graph,
    nodes: [...graph.nodes, { id: 'gate', type: 'human-gate', label: 'Review', position: { x: 100, y: 0 }, config: {} }],
    edges: [
      { ...graph.edges[0], id: 'entry-to-gate', target: 'gate' },
      { ...graph.edges[0], id: 'gate-to-output', source: 'gate' },
    ],
  };
  const busyWorkflow = await human('saveWorkflow', { workflowId, name: workflowName,
    expectedRevision: invalidWorkflow.revision, graph: busyGraph }) as { revision: string };
  const existingRun = await human('startWorkflow', { workflowId, initialInput: 'Existing review' }) as { runId: string };
  const busy = await invoke('handoff_delegation', payload) as DelegationHandoff;
  assert.equal(busy.status, 'failed', busy.message);
  assert.equal(busy.startRejectionCode, 'TRADEWIND_EXECUTION_BUSY');
  assert.equal(busy.operation, undefined);
  const busyState = await ready(rejected.revision);
  await runtime.monsoon.acknowledge(owner, delegationId, busyState.reports.at(-1)!.wakeRevision!);
  await human('stopWorkflow', { executionId: existingRun.runId });
  await human('saveWorkflow', { workflowId, name: workflowName, expectedRevision: busyWorkflow.revision, graph });

  await Promise.all([invoke('handoff_delegation', payload), invoke('handoff_delegation', payload)]);
  const transferred = await ready(busyState.revision);
  const [settled] = transferred.handoffs;
  assert.equal(settled.status, 'completed', settled.message);
  assert.equal(settled.startRejectionCode, undefined);
  assert.equal(settled.source.receiptId, artifactReceipt.id);
  assert.equal(settled.source.revision, String(current.revision));
  assert.equal(settled.target.resourceId, workflowId);
  assert.ok(settled.operation);
  assert.ok(settled.receiptId);
  const executionId = settled.operation.runId;
  const receiverReceipt = await invoke('read_delegation_receipt', { delegationId, receiptId: settled.receiptId }) as CollaborationReceipt;
  assert.equal(receiverReceipt.delegationId, delegationId);
  assert.equal(receiverReceipt.feature, 'tradewind');
  assert.equal(receiverReceipt.fact.status, 'completed');
  assert.equal(receiverReceipt.runId, executionId);
  const sourceReceipt = await invoke('read_delegation_receipt', { delegationId, receiptId: artifactReceipt.id }) as CollaborationArtifactReceipt;
  assert.equal(sourceReceipt.id, artifactReceipt.id);
  assert.equal(sourceReceipt.delegationId, delegationId);
  await assert.rejects(invoke('read_delegation_receipt', { delegationId, receiptId: settled.receiptId }, otherSession), /找不到委托/);

  const [report] = (await runtime.monsoon.snapshot(owner)).reports;
  assert.equal(report.feature, 'tradewind');
  assert.equal(report.handoffId, handoff.handoffId);
  assert.deepEqual(report.receiptIds, [receiverReceipt.id]);
  assert.deepEqual((await runtime.monsoon.snapshot(otherSession)).reports, []);

  const output = await human('readWorkflowRunArchive', { workflowId, executionId, kind: 'output' }) as { text: string };
  const envelopes = JSON.parse(output.text) as [{ source: string; content: string }];
  assert.equal(envelopes.length, 1);
  assert.equal(envelopes[0].source, 'entry');
  const handedOff = JSON.parse(envelopes[0].content) as { kind: string; receiptId: string; artifact: CollaborationArtifactReceipt['artifact'] };
  assert.equal(handedOff.kind, 'verified_feature_artifact');
  assert.equal(handedOff.receiptId, artifactReceipt.id);
  assert.deepEqual(handedOff.artifact, { artifactId: workshop.id, revision: String(current.revision), schemaVersion: 1,
    type: 'cyclone.organization', data: { mode: 'explicit', groups: organization(firstOrganization.revision, 'Current verification group').groups, relations: [] } });

  await runtime.dispose();
  runtime = launch();
  await runtime.restoreOperations();
  const replay = await invoke('handoff_delegation', payload) as DelegationHandoff;
  assert.equal(replay.operation?.runId, executionId);
  await assert.rejects(invoke('handoff_delegation', { ...payload, handoffId: 'different-key' }), /请沿原标识/);
  const runs = await invoke('list_workflow_runs', { workflowId }) as { items: { executionId: string }[] };
  assert.deepEqual(runs.items.map(run => run.executionId).sort(), [executionId, existingRun.runId].sort());
  await runtime.monsoon.acknowledge(owner, delegationId, report.revision);
  assert.equal((await invoke('accept_delegation', { delegationId }) as { status: string }).status, 'completed');

  const direct = await human('startWorkflow', { workflowId, initialInput: 'Regular start input' }) as { runId: string };
  const directStatus = await invoke('wait_operation', { feature: 'tradewind', operationId: workflowId,
    runId: direct.runId, timeoutMs: 3000 }) as { status: string };
  assert.equal(directStatus.status, 'completed');
  const directOutput = await human('readWorkflowRunArchive', { workflowId, executionId: direct.runId, kind: 'output' }) as { text: string };
  assert.equal(JSON.parse(directOutput.text)[0].content, savedEntrySeed);
});

test('an unbound Cyclone organizer selects a workshop, configures it, and cannot touch another', { timeout: 15_000 }, async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-cyclone-organize-'));
  const cyclone = createCycloneFeature({ dataDir });
  const router = new CollaborationRouter([cyclone.module]);
  const runtime = createFeatureDelegationRuntime(dataDir, router, [CYCLONE_DELEGATION_TARGET]);
  t.after(async () => {
    await runtime.dispose();
    await cyclone.shutdown();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const workshop = await cyclone.workshops.create({ title: 'Release verification' });
  const other = await cyclone.workshops.create({ title: 'Unrelated operations' });
  const objective = `在“${workshop.title}”把审计工位组织为发布核验组。交付已生效的协作图版本。`;
  const config = { access: 'organize', feature: 'cyclone', objective, requestId: 'organize-release' };
  await writeFixture(agentRegistryFile(dataDir), { [owner.agentId]: { model: 'fixture:model' } });
  const seat = await cyclone.workshops.addSeat({ workshopId: workshop.id, agentId: owner.agentId, title: '审计' });
  const groups = [{ id: 'release-review', title: '发布核验组', seatIds: [seat.id], position: { x: 5, y: 8 } }];
  let selectedResourceId: string | undefined;
  let verifiedRevision: number | undefined;
  const provider = await startNativeProvider(({ messages, tools }, response, step) => {
    const offered = tools.map(tool => tool.function.name);
    assert.ok(offered.includes('list_collaboration_workshops'));
    if (step >= 5) assert.ok(offered.includes('update_collaboration_structure'));
    assert.ok(!offered.some(tool => /^start_|^create_collaboration_group$/.test(tool)));
    const result = messages.filter(message => message.role === 'tool').at(-1)?.content;
    const reply = (tool: string, args: unknown) => modelTool(response, step, tool, args);
    switch (step) {
      case 1: {
        const system = messages.find(message => message.role === 'system')!.content;
        assert.match(system, /自行决定常规组织选择、分工、核验/);
        assert.match(system, /按需查询候选.*bind_delegation_resource/);
        assert.match(system, /只引用已有回执/);
        const context = JSON.parse(messages.find(message => message.role === 'user')!.content);
        assert.equal(context.objective, objective);
        assert.equal(context.access, 'organize');
        assert.equal(context.resourceId, undefined);
        assert.ok(offered.includes('bind_delegation_resource'));
        return reply('list_collaboration_workshops', {});
      }
      case 2: {
        const listed = JSON.parse(result!) as { items: { workshopId: string; title: string }[] };
        selectedResourceId = listed.items.find(item => item.title === workshop.title)?.workshopId;
        assert.equal(selectedResourceId, workshop.id);
        return reply('read_collaboration_thread', { workshopId: selectedResourceId, target: 'seat', targetId: seat.id });
      }
      case 3:
        assert.match(result!, /当前 Agent 未启用此框架能力|先绑定/);
        return reply('bind_delegation_resource', { resourceId: 'cyc-missing-before-binding' });
      case 4:
        assert.match(result!, /工作室不存在|无法核验|找不到|未找到/);
        return reply('bind_delegation_resource', { resourceId: selectedResourceId });
      case 5:
        assert.deepEqual(JSON.parse(result!), { resourceId: selectedResourceId });
        return reply('read_collaboration_structure', { workshopId: other.id });
      case 6:
        assert.match(result!, /当前 Agent 未启用此框架能力/);
        return reply('update_collaboration_structure', { workshopId: other.id, expectedRevision: 0, groups: [], externalRelations: [] });
      case 7:
        assert.match(result!, /当前 Agent 未启用此框架能力/);
        return reply('read_collaboration_structure', { workshopId: selectedResourceId, view: 'seats' });
      case 8: {
        const read = JSON.parse(result!);
        assert.equal(read.workshopId, selectedResourceId);
        assert.equal(read.items.find((item: { title: string }) => item.title === '审计').seatId, seat.id);
        return reply('update_collaboration_structure', { workshopId: selectedResourceId, expectedRevision: read.revision,
          groups, externalRelations: [] });
      }
      case 9: {
        const updated = JSON.parse(result!);
        assert.equal(updated.workshopId, selectedResourceId);
        return reply('read_collaboration_structure', { workshopId: selectedResourceId, revision: updated.revision, view: 'groups' });
      }
      case 10: {
        const verified = JSON.parse(result!);
        assert.equal(verified.workshopId, selectedResourceId);
        assert.deepEqual(verified.items, groups);
        verifiedRevision = verified.revision;
        return reply('report_delegation', { kind: 'delivery', text: `已核验 ${selectedResourceId} 协作图版本 ${verifiedRevision}` });
      }
      default: assert.fail('organizer continued after verified delivery');
    }
  });
  t.after(provider.close);
  await writeFixture(providersFile(dataDir), { providers: [{ id: 'fixture', baseUrl: provider.url, models: ['model'] }] });
  await runtime.settings.bind('cyclone', 'fixture:model');

  const sourceTools = await runtime.gateway.tools(identity);
  assert.ok(sourceTools.some(tool => tool.name === 'start_delegation'));
  assert.ok(sourceTools.some(tool => tool.name === 'read_collaboration_structure'));
  assert.ok(sourceTools.every(tool => tool.name !== 'update_collaboration_structure' && tool.name !== 'start_collaboration_seat_chat'));
  await assert.rejects(runtime.gateway.invokeTool('update_collaboration_structure', { workshopId: workshop.id }, identity),
    error => error instanceof FrameworkError && error.data.code === 'MONSOON_FEATURE_OBSERVATION_ONLY');
  const created = await runtime.gateway.invokeTool('start_delegation', config, identity) as { id: string; revision: number };
  const { record, wake } = await runtime.engine.wait(owner, created.id, { afterRevision: created.revision, timeoutMs: 3000 });
  provider.assertHealthy();
  assert.equal(wake, true);
  assert.equal(record.status, 'delivery', record.reports.at(-1)?.text);
  assert.equal(record.resourceId, undefined);
  assert.equal(record.selectedResourceId, workshop.id);
  assert.equal(record.reports.at(-1)?.sender?.agentId, 'coordinator:cyclone');
  const persisted = await cyclone.workshops.organization(workshop.id);
  assert.equal(persisted.organization?.revision, verifiedRevision);
  assert.deepEqual(persisted.organization?.groups.map(({ size: _size, ...group }) => group), groups);
  assert.equal((await cyclone.workshops.organization(other.id)).organization, null);
  assert.equal((await runtime.gateway.invokeTool('start_delegation', config, identity) as { id: string }).id, created.id);
  const [report] = (await runtime.monsoon.snapshot(owner)).reports;
  assert.equal(report.kind, 'delivery');
  assert.match(report.text, new RegExp(`版本 ${verifiedRevision}$`));
  assert.equal((await runtime.gateway.invokeTool('accept_delegation', { delegationId: created.id }, identity) as { status: string }).status, 'completed');
});

test('a real authorized Cyclone seat settles before the organizer can deliver its verified work', { timeout: 15_000 }, async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-cyclone-monitor-'));
  const cyclone = createCycloneFeature({ dataDir });
  const router = new CollaborationRouter([cyclone.module]);
  const runtime = createFeatureDelegationRuntime(dataDir, router, [CYCLONE_DELEGATION_TARGET]);
  let releaseSeat!: () => void;
  const letSeatFinish = new Promise<void>(resolve => { releaseSeat = resolve; });
  t.after(async () => {
    releaseSeat();
    await runtime.dispose();
    await cyclone.shutdown();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const workshop = await cyclone.workshops.create({ title: 'Compatibility verification' });
  await writeFixture(agentRegistryFile(dataDir), {
    [owner.agentId]: { model: 'fixture:coordinator' },
    'audit-worker': { model: 'fixture:worker', config: { toolMode: 'selected', tools: [] } },
  });
  const seat = await cyclone.workshops.addSeat({ workshopId: workshop.id, agentId: 'audit-worker', title: '固定核验工位' });
  const task = '核对给出的兼容性样例，报告重试时丢失的字段。';
  const finding = '兼容性核验发现：重试路径会丢失 sourceVersion。';
  const progress = '固定核验工位已启动，等待它提交结果。';
  const premature = '过早交付：只知道工位已经启动。';
  let seatStarts = 0;
  let coordinatorStep = 0;
  let operation: OperationIdentity | undefined;
  let verifiedReceiptId: string | undefined;
  const provider = await startNativeProvider(async ({ model, messages, tools }, response, step) => {
    if (model === 'worker') {
      seatStarts += 1;
      assert.ok(messages.some(message => message.role === 'user' && message.content.includes(task)));
      await letSeatFinish;
      return modelText(response, finding);
    }
    assert.equal(model, 'coordinator');
    assert.ok(tools.some(tool => tool.function.name === 'start_collaboration_seat_chat'));
    assert.ok(!tools.some(tool => tool.function.name === 'create_collaboration_group'));
    const guidance = messages.find(message => message.role === 'system')?.content ?? '';
    assert.match(guidance, /实际开放的 compact_collaboration_.*压缩下游对话/);
    const result = messages.filter(message => message.role === 'tool').at(-1)?.content;
    const reply = (tool: string, args: unknown) => modelTool(response, step, tool, args);
    switch (++coordinatorStep) {
      case 1:
        return reply('read_collaboration_structure', { workshopId: workshop.id, view: 'seats' });
      case 2: {
        const read = JSON.parse(result!) as { items: { title: string; seatId: string }[] };
        const worker = read.items.find(item => item.title === seat.title);
        assert.ok(worker);
        assert.equal(worker.seatId, seat.id);
        return reply('start_collaboration_seat_chat', { workshopId: workshop.id, seatId: worker.seatId, text: task });
      }
      case 3:
        operation = JSON.parse(result!) as OperationIdentity;
        assert.equal(operation.operationId, cycloneOperationId('seat', workshop.id, seat.id));
        assert.ok(operation.runId);
        return reply('report_delegation', { kind: 'delivery', text: premature });
      case 4:
        assert.match(result!, /下游运行待结算/);
        return reply('report_delegation', { kind: 'information', text: progress });
      case 5:
        assert.match(result!, /汇报已记录/);
        return modelText(response, '等待已登记工位完成。');
      case 6: {
        assert.equal(result, undefined);
        const context = JSON.parse(messages.find(message => message.role === 'user')!.content) as {
          receipts: { id: string; fact: OperationIdentity & { status: string } }[];
        };
        const receipt = context.receipts.find(receipt => receipt.fact.runId === operation?.runId && receipt.fact.status === 'completed');
        assert.ok(receipt);
        const recordedFacts = messages.filter(message => message.role === 'user').slice(1)
          .map(message => JSON.parse(message.content) as { type: string; receiptIds?: string[] });
        assert.ok(recordedFacts.some(item => item.type === '运行事实' && item.receiptIds?.includes(receipt.id)));
        verifiedReceiptId = receipt.id;
        return reply('read_collaboration_thread', { workshopId: workshop.id, target: 'seat', targetId: seat.id });
      }
      case 7: {
        const thread = JSON.parse(result!) as { items: { role: string; content: string }[] };
        const delivered = thread.items.find(item => item.role === 'assistant' && item.content.includes('sourceVersion'));
        assert.ok(delivered);
        assert.ok(verifiedReceiptId);
        assert.equal(delivered.content, finding);
        return reply('report_delegation', { kind: 'delivery', text: delivered.content, receiptIds: [verifiedReceiptId] });
      }
      default: assert.fail('organizer continued after verified work');
    }
  });
  t.after(provider.close);
  await writeFixture(providersFile(dataDir), { providers: [{ id: 'fixture', baseUrl: provider.url, models: ['coordinator', 'worker'] }] });
  await runtime.settings.bind('cyclone', 'fixture:coordinator');

  const notices: { wake: boolean; progress?: string }[] = [];
  t.after(runtime.monsoon.subscribe(owner, notice => notices.push({ wake: notice.wake, progress: notice.progress?.text })));
  const created = await runtime.gateway.invokeTool('start_delegation', {
    feature: 'cyclone', access: 'organize', resourceId: workshop.id, allowExecution: true, objective: task,
  }, identity) as { id: string; revision: number };
  const deadline = Date.now() + 3000;
  let parked: DelegationRecord;
  for (;;) {
    provider.assertHealthy();
    parked = await runtime.engine.inspect(owner, created.id);
    if (parked.status === 'waiting' && seatStarts === 1) break;
    assert.notEqual(parked.status, 'failed', parked.reports.at(-1)?.text);
    assert.ok(Date.now() < deadline, `Expected one real seat run and a parked coordinator, found ${seatStarts}/${parked.status}`);
    await delay(10);
  }
  assert.deepEqual(parked.reports.map(report => [report.kind, report.text]), [['information', progress]]);
  assert.equal(parked.reports[0].wakeRevision, undefined);
  assert.ok(notices.some(notice => !notice.wake && notice.progress === progress));
  assert.ok(notices.every(notice => !notice.wake));
  assert.deepEqual(await runtime.monsoon.snapshot(owner), { outstanding: true, reports: [] });
  const parkedWait = await runtime.engine.wait(owner, created.id, { afterRevision: created.revision, timeoutMs: 25 });
  assert.equal(parkedWait.timedOut, true);
  assert.equal(parkedWait.wake, false);
  assert.ok(operation);
  const receipts = new CollaborationReceiptStore(dataDir, router);
  const runningReceipts = await receipts.list(created.id);
  assert.ok(runningReceipts.some(receipt => receipt.runId === operation?.runId && receipt.fact.status === 'running'));
  assert.ok(runningReceipts.every(receipt => receipt.fact.status !== 'completed'));

  releaseSeat();
  const finished = await runtime.engine.wait(owner, created.id, { afterRevision: parked.revision, timeoutMs: 3000 });
  provider.assertHealthy();
  assert.equal(finished.wake, true);
  assert.equal(finished.record.status, 'delivery', finished.record.reports.at(-1)?.text);
  assert.ok(finished.record.generation > parked.generation);
  assert.equal(seatStarts, 1);
  assert.deepEqual(finished.record.reports.map(report => report.text), [progress, finding]);
  assert.ok(verifiedReceiptId);
  const verified = await runtime.gateway.invokeTool('read_delegation_receipt', {
    delegationId: created.id, receiptId: verifiedReceiptId,
  }, identity) as CollaborationReceipt;
  assert.equal(verified.fact.status, 'completed');
  assert.equal(verified.operationId, operation.operationId);
  assert.equal(verified.runId, operation.runId);
  assert.equal((await cyclone.runs.get(operation.operationId, operation.runId))?.status, 'completed');
  const [delivery] = (await runtime.monsoon.snapshot(owner)).reports;
  assert.equal(delivery.text, finding);
  assert.deepEqual(delivery.receiptIds, [verifiedReceiptId]);
});

async function writeFixture(file: string, value: unknown) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(value));
}

async function startScopedReadProvider(workshopId: string, otherWorkshopId: string, cycloneQueries: readonly string[]) {
  const checkedRevisions: number[] = [];
  let denied = false;
  const provider = await startNativeProvider(({ messages, tools }, response, step) => {
    const offered = tools.map(tool => tool.function.name);
    assert.ok(offered.includes('read_collaboration_structure'));
    assert.ok(offered.includes('report_delegation'));
    assert.ok(offered.every(tool => ['report_delegation', 'checkpoint_delegation_context'].includes(tool) || cycloneQueries.includes(tool)));
    const context = JSON.parse(messages.find(message => message.role === 'user')!.content);
    assert.equal(context.access, 'inspect');
    assert.equal(context.resourceId, workshopId);
    const result = messages.filter(message => message.role === 'tool').at(-1)?.content;
    if (!result) {
      modelTool(response, step, 'read_collaboration_structure', { workshopId: denied ? workshopId : otherWorkshopId });
    } else if (!denied) {
      assert.match(result, /当前 Agent 未启用此框架能力/);
      denied = true;
      modelTool(response, step, 'read_collaboration_structure', { workshopId });
    } else {
      const checked = JSON.parse(result);
      assert.equal(checked.workshopId, workshopId);
      assert.equal(checked.mode, 'explicit');
      checkedRevisions.push(checked.revision);
      modelTool(response, step, 'report_delegation', { kind: 'delivery', text: `Checked workshop ${workshopId} version ${checked.revision}` });
    }
  });
  return { ...provider, checkedRevisions, deniedOtherWorkshop: () => denied };
}

interface NativeRequest {
  model: string;
  messages: { role: string; content: string }[];
  tools: { function: { name: string } }[];
}

async function startNativeProvider(respond: (request: NativeRequest, response: ServerResponse, step: number) => void | Promise<void>) {
  let failure: unknown;
  let step = 0;
  const server = createServer(async (request, response) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const payload = JSON.parse(Buffer.concat(chunks).toString()) as NativeRequest;
      assert.equal(request.url, '/v1/chat/completions');
      await respond(payload, response, ++step);
    } catch (error) { failure = error; response.statusCode = 400; response.end('fixture failure'); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return { url: `http://127.0.0.1:${address.port}/v1`, assertHealthy: () => assert.ifError(failure),
    async close() { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); },
  };
}

function modelTool(response: ServerResponse, step: number, name: string, args: unknown) {
  const delta = { tool_calls: [{ index: 0, id: `fixture-call-${step}`, type: 'function',
    function: { name, arguments: JSON.stringify(args) } }] };
  modelReply(response, delta, 'tool_calls');
}

function modelText(response: ServerResponse, content: string) {
  modelReply(response, { content }, 'stop');
}

function modelReply(response: ServerResponse, delta: unknown, finishReason: string) {
  response.setHeader('Content-Type', 'text/event-stream');
  response.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: finishReason }] })}\n\ndata: [DONE]\n\n`);
}
