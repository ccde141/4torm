import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import Fastify from 'fastify';
import type { FeatureModule } from '../engine/collaboration/contracts.js';
import { OperationNotifier } from '../engine/collaboration/operation-notifier.js';
import type { CollaborationReceipt } from '../engine/collaboration/receipts.js';
import { CollaborationRouter } from '../engine/collaboration/router.js';
import { createCollaborationRuntime } from '../engine/collaboration/runtime.js';
import type { DelegationRecord, FeatureDelegationOwner } from '../engine/delegation/public.js';
import { FeedbackEngine } from '../engine/feedback/public.js';
import { frameworkError } from '../engine/shared/framework-error.js';
import { delegationSettingsRoutes } from '../routes/delegation-settings.js';
import { installHumanIdentityPort } from '../routes/collaboration-context.js';
import { installFrameworkErrorHandler } from '../routes/error-handler.js';
import { agentRegistryFile, providersFile } from './data-paths.js';
import { isConfirmedCoordinatorOffline } from './feature-coordinator-runner.js';
import { createFeatureDelegationRuntime, type CoordinatorObservationPort } from './feature-delegation.js';
import type { ReActStreamEvent } from '../engine/shared/react/native-loop.js';

test('instructions expand only explicitly granted actions on the original resource and preserve request idempotency', async t => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), '4torm-delegation-grants-'));
  const feature = 'grant-fixture';
  const resourceId = 'work-1';
  let propagatedAdministration = false;
  const module: FeatureModule = {
    manifest: { id: feature, title: 'Grant fixture', version: 1, operation: { inspect: true, wait: false },
      agentCapability: { id: feature, title: 'Grant fixture', route: 'Grant fixture', guidance: 'Use scoped test actions.' },
      methods:
      ([
        ['edit', 'design', 'inline'], ['start', 'execute', 'operation'], ['reset', 'administer', 'inline'],
      ] as const).map(([id, permission, mode]) => ({
        id, kind: 'command', permission, audiences: ['agent'], output: { mode },
        inputSchema: { type: 'object' }, agentTool: { name: `${id}_grant_fixture`, description: id },
      })) },
    handlers: {
      edit: { parse: input => input, async invoke(context) {
        propagatedAdministration = context.delegationAdminister === true;
        return 'edited';
      } },
      start: { parse: input => input, invoke: async () => ({ operationId: resourceId, runId: 'run-1' }) },
      reset: { parse: input => input, invoke: async () => 'reset' },
    },
    operations: { inspect: async () => ({ operationId: resourceId, runId: 'run-1', title: 'Fixture', status: 'completed' }) },
  };
  const runtime = createFeatureDelegationRuntime(dataDir, new CollaborationRouter([module]), [{
    feature, instructions: 'Exercise scoped authorization.',
    actions: ['edit_grant_fixture', 'start_grant_fixture', 'reset_grant_fixture'],
    resourceForAction: () => input => (input as { resourceId?: string }).resourceId,
  }]);
  t.after(async () => { await runtime.dispose(); await rm(dataDir, { recursive: true, force: true }); });
  const owner = { agentId: 'season', sessionId: 'session-1' };
  const identity = { ...owner, role: 'monsoon' as const };
  const registry = agentRegistryFile(dataDir);
  await writeFixture(registry, { season: { model: 'fixture:model' } });
  const invoke = (tool: string, input: unknown) => runtime.gateway.invokeTool(tool, input, identity);
  const start = { feature, resourceId, access: 'configure', objective: 'Update settings', requestId: 'initial' };
  const created = await invoke('start_delegation', start) as { id: string };
  const inspect = () => runtime.engine.inspect(owner, created.id);
  assert.deepEqual((await inspect()).actions, ['edit_grant_fixture']);
  const execution = { delegationId: created.id, text: 'Start it', allowExecution: true, requestId: 'execute' };
  const admin = { delegationId: created.id, text: 'Administer it', allowAdminister: true, requestId: 'admin' };
  await Promise.all([invoke('instruct_delegation', execution), invoke('instruct_delegation', admin)]);
  const expanded = await inspect();
  assert.deepEqual(expanded.actions, ['edit_grant_fixture', 'reset_grant_fixture', 'start_grant_fixture']);
  assert.equal(expanded.commands.find(command => command.requestId === 'admin')?.allowAdminister, true);
  await invoke('instruct_delegation', admin);
  await assert.rejects(invoke('instruct_delegation', { ...admin, allowAdminister: false }), /另一条指令/);
  assert.equal((await inspect()).commands.length, 2);
  assert.equal((await invoke('start_delegation', start) as { id: string }).id, created.id);

  const coordinator = { agentId: 'coordinator:grant-fixture', role: 'coordinator' as const, coordinatorFeature: feature,
    delegationId: created.id, generation: expanded.generation, delegationOwner: owner,
    delegationScope: { access: 'configure' as const, resourceId }, delegationActions: expanded.actions,
    delegationAdminister: true, async assertCurrent() {} };
  await assert.rejects(runtime.gateway.invokeTool('reset_grant_fixture', { resourceId: 'work-2' }, coordinator), /未启用/);
  assert.equal(await runtime.gateway.invokeTool('reset_grant_fixture', { resourceId }, coordinator), 'reset');
  assert.equal(await runtime.gateway.invokeTool('edit_grant_fixture', { resourceId }, coordinator), 'edited');
  assert.equal(propagatedAdministration, true);
  await writeFixture(registry, { season: { model: 'fixture:model',
    config: { toolMode: 'selected', tools: ['edit_grant_fixture'] } } });
  await assert.rejects(runtime.gateway.invokeTool('reset_grant_fixture', { resourceId }, coordinator), /未启用/);
  assert.equal(await runtime.gateway.invokeTool('edit_grant_fixture', { resourceId }, coordinator), 'edited');
  assert.equal(propagatedAdministration, false);
  await assert.rejects(invoke('instruct_delegation', { ...admin, requestId: 'revoked' }), /无法调用/);
  assert.equal((await inspect()).commands.length, 2);
});

test('a model-only coordinator configures a registered feature and returns the verified receipt to the source session', { timeout: 12_000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), '4torm-feature-delegation-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const operation = { operationId: 'fixture-work', runId: 'fixture-run' };
  const notifications = new OperationNotifier();
  let status: 'running' | 'completed' = 'running';
  let configurations = 0;
  const id = 'custom-area';
  const resourceId = 'fixture-resource';
  const mod: FeatureModule = {
    manifest: { id, title: 'Custom', version: 1, operation: { inspect: true, wait: true },
      agentCapability: { id, title: 'Custom', route: 'Custom work', guidance: 'Use registered action' },
      methods: [
        { id: 'configure', kind: 'command', audiences: ['agent'], permission: 'design', output: { mode: 'operation' },
          inputSchema: { type: 'object', additionalProperties: false, required: ['resourceId'],
            properties: { resourceId: { type: 'string' } } },
          agentTool: { name: 'configure_fixture_area', description: 'Configure fixture area' } },
        { id: 'start', kind: 'command', audiences: ['agent'], permission: 'execute', output: { mode: 'inline' },
          inputSchema: { type: 'object' }, agentTool: { name: 'start_fixture_job', description: 'Start fixture' } },
      ] },
    handlers: { configure: { parse: input => input, invoke: async (context, input) => {
      assert.equal(context.actor.id, 'coordinator:custom-area');
      assert.deepEqual(input, { resourceId });
      configurations++;
      return operation;
    } }, start: { parse: input => input, invoke: async () => assert.fail('coordinator started a runtime job') } },
    operations: {
      inspect: async input => input.runId === operation.runId ? { ...operation, title: 'Fixture', status } : null,
      subscribe: (input, listener) => notifications.subscribe(input, listener),
      receiptExtension: async fact => ({ schemaVersion: 2, data: { evidencedStatus: fact.status } }),
    },
  };
  const router = new CollaborationRouter([mod]);
  const runtime = createFeatureDelegationRuntime(dir, router, [{ feature: id, instructions: 'Check and configure the fixture.',
    actions: ['configure_fixture_area', 'start_fixture_job'],
    resourceForAction: name => name === 'configure_fixture_area'
      ? input => (input as { resourceId?: string } | null)?.resourceId : undefined,
  }]);
  let calls = 0;
  let providerFailure: unknown;
  const server = createServer(async (request, response) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const { messages, tools } = JSON.parse(Buffer.concat(chunks).toString()) as {
        messages: { role: string; content: string }[];
        tools: { function: { name: string } }[];
      };
      assert.equal(request.url, '/v1/chat/completions');
      assert.deepEqual(tools.map(tool => tool.function.name), ['configure_fixture_area', 'checkpoint_delegation_context', 'report_delegation']);
      const guidance = messages.find(message => message.role === 'system')?.content ?? '';
      assert.match(guidance, /长任务.*checkpoint_delegation_context.*nextStep/s);
      assert.doesNotMatch(guidance, /压缩下游对话|compact_/);
      calls++;
      if (calls === 1) modelTool(response, 'configure_fixture_area', { resourceId });
      else if (calls === 2) modelTool(response, 'report_delegation', { kind: 'information', text: 'Started.' });
      else if (calls === 3) modelText(response, 'Waiting for the registered operation.');
      else {
        const context = JSON.parse(messages.find(message => message.role === 'user')!.content) as {
          receipts: { id: string; fact: { status: string } }[];
        };
        const receipt = context.receipts.find(item => item.fact.status === 'completed');
        assert.ok(receipt);
        modelTool(response, 'report_delegation', { kind: 'delivery', text: 'Delivered.', receiptIds: [receipt.id] });
      }
    } catch (error) { providerFailure = error; response.statusCode = 400; response.end('fixture failure'); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await runtime.dispose(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  await writeFixture(agentRegistryFile(dir), { season: { model: 'fixture:model' } });
  await writeFixture(providersFile(dir), { providers: [{ id: 'fixture', baseUrl: `http://127.0.0.1:${address.port}/v1`, models: ['model'] }] });
  await runtime.engine.initialize();
  const owner = { agentId: 'season', sessionId: 'season-session' };
  const identity = { ...owner, role: 'monsoon' as const };
  const tools = async () => (await runtime.gateway.tools(identity)).map(tool => tool.name);
  assert.ok((await tools()).includes('start_delegation'));
  await runtime.settings.bind(id, 'fixture:model');
  assert.ok((await tools()).includes('start_delegation'));
  assert.ok(!(await tools()).includes('start_fixture_job'));
  const created = await runtime.gateway.invokeTool('start_delegation', {
    feature: id, access: 'configure', resourceId, objective: 'Finish the fixture',
  },
    identity) as DelegationRecord;
  const scope = await runtime.engine.inspect(owner, created.id);
  assert.equal(scope.access, 'configure');
  assert.equal(scope.resourceId, resourceId);
  assert.deepEqual(scope.actions, ['configure_fixture_area']);
  const progress: { wake: boolean; kind?: string }[] = [];
  const unsubscribe = runtime.monsoon.subscribe(owner, event => progress.push({ wake: event.wake, kind: event.progress?.kind }));
  try {
    await eventually(async () => {
      assert.ifError(providerFailure);
      const record = await runtime.engine.inspect(owner, created.id);
      if (record.status === 'failed') assert.fail(record.reports.at(-1)?.text);
      return record.status === 'waiting';
    });
    assert.deepEqual(await runtime.monsoon.snapshot(owner), { outstanding: true, reports: [] });
    assert.ok(progress.some(event => !event.wake && event.kind === 'information'));
    assert.equal((await runtime.settings.status(id)).availability, 'online');
    status = 'completed';
    notifications.publish(operation);
    const delivered = await runtime.engine.wait(owner, created.id, { afterRevision: created.revision, timeoutMs: 3000 });
    assert.ifError(providerFailure);
    assert.equal(delivered.record.status, 'delivery');
    assert.equal(configurations, 1);
    const [report] = (await runtime.monsoon.snapshot(owner)).reports;
    assert.equal(report.kind, 'delivery');
    assert.equal(report.sender?.agentId, 'coordinator:custom-area');
    const receipt = await runtime.gateway.invokeTool('read_delegation_receipt',
      { delegationId: created.id, receiptId: report.receiptIds[0] }, identity) as CollaborationReceipt;
    assert.equal(receipt.fact.status, 'completed');
    assert.deepEqual(receipt.extension, { schemaVersion: 2, data: { evidencedStatus: 'completed' } });
    await assert.rejects(runtime.gateway.invokeTool('read_delegation_receipt', { delegationId: created.id, receiptId: report.receiptIds[0] },
      { ...identity, sessionId: 'another-session' }));
    await runtime.monsoon.acknowledge(owner, created.id, report.revision);
    await runtime.gateway.invokeTool('accept_delegation', { delegationId: created.id }, identity);
    assert.deepEqual(await runtime.monsoon.snapshot(owner), { outstanding: false, reports: [] });
  } finally { unsubscribe(); }
});

test('settings requires human administration and exposes registered targets only', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), '4torm-coordinator-settings-'));
  const runtime = createFeatureDelegationRuntime(dir, new CollaborationRouter(), [{ feature: 'custom', instructions: '', actions: [] }]);
  const app = Fastify();
  t.after(async () => { await app.close(); await runtime.dispose(); await rm(dir, { recursive: true, force: true }); });
  installFrameworkErrorHandler(app);
  installHumanIdentityPort(app, { resolve: request => request.headers['x-fixture-admin'] === 'allowed'
    ? { id: 'tester', enabledFeatures: ['custom'], permissions: ['administer'] } : null });
  await app.register(delegationSettingsRoutes, { prefix: '/api/settings', settings: runtime.settings });
  const get = { method: 'GET' as const, url: '/api/settings/delegation' };
  assert.equal((await app.inject(get)).statusCode, 403);
  const headers = { 'x-fixture-admin': 'allowed' };
  assert.deepEqual((await app.inject({ ...get, headers })).json(), [
    { feature: 'custom', title: 'custom', modelKey: null, availability: 'unknown' },
  ]);
  const put = { method: 'PUT' as const, url: `${get.url}/custom`, headers };
  await writeFixture(providersFile(dir), { providers: [{ id: 'fixture', baseUrl: 'http://127.0.0.1:9/v1', models: ['reasoner'] }] });
  assert.equal((await app.inject({ ...put, payload: { agentId: 'old' } })).statusCode, 400);
  assert.equal((await app.inject({ ...put, payload: { modelKey: 'fixture:missing' } })).statusCode, 400);
  assert.equal((await app.inject({ ...put, url: `${get.url}/other`, payload: { modelKey: null } })).statusCode, 403);
  assert.deepEqual((await app.inject({ ...put, payload: { modelKey: 'fixture:reasoner' } })).json(),
    { feature: 'custom', title: 'custom', modelKey: 'fixture:reasoner', availability: 'unknown' });
  assert.deepEqual((await app.inject({ ...put, payload: { modelKey: null } })).json(),
    { feature: 'custom', title: 'custom', modelKey: null, availability: 'unknown' });
});

test('registered areas start, receive, and hand off a delegation through the same core without a chat session',
  { timeout: 12_000 }, async t => {
    const dir = await mkdtemp(path.join(os.tmpdir(), '4torm-participant-integration-'));
    const initiator = { feature: 'scheduler-fixture', actor: { type: 'system', id: 'schedule' }, scopeId: 'tick-1' } as const;
    const recipient = { feature: 'review-fixture', actor: { type: 'human', id: 'reviewer' }, scopeId: 'inbox-1' } as const;
    const producer = 'producer-fixture';
    const artifactAction = 'read_fixture_artifact';
    const reviewAction = 'start_fixture_review';
    const operation = { operationId: 'review-job', runId: 'run-1' };
    let reviewStarts = 0;
    const source: FeatureModule = { manifest: { id: initiator.feature, title: 'Scheduler', version: 1, methods: [] }, handlers: {} };
    const producingArea: FeatureModule = {
      manifest: { id: producer, title: 'Producer', version: 1,
        agentCapability: { id: producer, title: 'Producer', route: 'Produce', guidance: 'Read product' },
        methods: [{ id: 'read', permission: 'observe', kind: 'query', audiences: ['agent', 'internal'],
          agentTool: { name: artifactAction, description: 'Read product' }, inputSchema: { type: 'object' }, output: { mode: 'inline' } }] },
      handlers: { read: { parse: input => input, invoke: async () => ({ revision: 'v1' }) } },
      artifact: { readAction: artifactAction, async read(artifactId, revision, context) {
        assert.deepEqual(context.actor, { ...initiator.actor, actingAs: 'system' });
        return { artifactId, revision, schemaVersion: 1, type: 'fixture-result', data: { answer: 42 } };
      } },
    };
    const reviewingArea: FeatureModule = {
      manifest: { id: recipient.feature, title: 'Review', version: 1, operation: { inspect: true, wait: false },
        agentCapability: { id: recipient.feature, title: 'Review', route: 'Review', guidance: 'Review the product' },
        methods: [{ id: 'start', permission: 'execute', kind: 'command', audiences: ['agent', 'internal'],
          agentTool: { name: reviewAction, description: 'Start review' }, inputSchema: { type: 'object' }, output: { mode: 'operation' } }] },
      handlers: { start: { parse: input => input, async invoke(context, input) {
        reviewStarts++;
        assert.deepEqual(context.actor, { ...recipient.actor, actingAs: 'human' });
        assert.equal((input as { answer: number }).answer, 42);
        return operation;
      } } },
      operations: { inspect: async identity => identity.runId === operation.runId
        ? { ...operation, title: 'Review', status: 'completed' } : null },
    };
    const feedback = new FeedbackEngine();
    const router = createCollaborationRuntime({ modules: [source, producingArea, reviewingArea], activity: feedback.activity });
    feedback.bindOperations(router);
    const authorize = (expected: FeatureDelegationOwner, action: string) => async (owner: FeatureDelegationOwner) =>
      owner.actor.type === expected.actor.type && owner.actor.id === expected.actor.id && owner.scopeId === expected.scopeId
        ? new Set([action]) : null;
    const runtime = createFeatureDelegationRuntime(dir, router, [{
      feature: producer, instructions: 'Deliver the fixture result.', actions: [artifactAction],
      resourceForAction: () => input => (input as { resourceId?: string })?.resourceId,
    }], [{
      feature: recipient.feature, action: reviewAction,
      input: (resourceId, artifact) => ({ resourceId, ...artifact.data }),
    }], [
      { feature: initiator.feature, actions: authorize(initiator, artifactAction) },
      { feature: recipient.feature, actions: authorize(recipient, reviewAction) },
    ]);
    feedback.activity.registerSource('delegations', runtime.activity);
    const server = createServer(async (request, response) => {
      for await (const _chunk of request) { /* Consume this isolated fixture's request. */ }
      modelTool(response, 'report_delegation', { kind: 'delivery', text: 'Producer delivered.' });
    });
    t.after(async () => {
      await runtime.dispose();
      server.closeAllConnections();
      if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
      await rm(dir, { recursive: true, force: true });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    await writeFixture(providersFile(dir), { providers: [{ id: 'fixture', baseUrl: `http://127.0.0.1:${address.port}/v1`, models: ['model'] }] });
    await runtime.engine.initialize();
    await runtime.settings.bind(producer, 'fixture:model');

    const input = { feature: producer, objective: 'Produce', access: 'inspect', resourceId: 'product-1', requestId: 'tick-1' };
    await assert.rejects(runtime.participants.invoke({ ...initiator, scopeId: 'unregistered' }, 'start_delegation', input));
    await assert.rejects(runtime.participants.invoke(recipient, 'start_delegation', input));
    const created = await runtime.participants.invoke(initiator, 'start_delegation', input, { recipient }) as DelegationRecord;
    await eventually(async () => (await runtime.participants.list(recipient))[0]?.status === 'delivery');
    const [record] = await runtime.participants.list(recipient);
    assert.deepEqual(record.initiator, initiator);
    assert.deepEqual(record.owner, recipient);
    assert.equal(record.reports[0].sender?.agentId, `coordinator:${producer}`);
    await assert.rejects(runtime.participants.invoke(initiator, 'inspect_delegation', { delegationId: created.id }));
    const artifact = await runtime.participants.invoke(recipient, 'prepare_delegation_artifact',
      { delegationId: created.id, revision: 'v1' }) as { id: string };
    const handoff = { delegationId: created.id, handoffId: 'review-1', receiptId: artifact.id,
      targetFeature: recipient.feature, targetResourceId: operation.operationId };
    const result = await runtime.participants.invoke(recipient, 'handoff_delegation', handoff);
    assert.deepEqual(await runtime.participants.invoke(recipient, 'handoff_delegation', handoff), result);
    assert.equal(reviewStarts, 1);

    const context = { actor: { ...recipient.actor, actingAs: 'human' as const }, audience: 'human' as const,
      permissions: new Set(['observe'] as const), enabledFeatures: new Set([initiator.feature, producer, recipient.feature]), requestId: 'review-ui' };
    const fact = await feedback.openOperation({ feature: recipient.feature, ...operation }, context).snapshot();
    assert.equal(fact.status, 'completed');
    const { events } = await feedback.openActivity(recipient, context).snapshot();
    assert.equal(events[0].source.feature, initiator.feature);
    assert.ok(events.some(event => event.stage === 'delivery' && event.target.feature === recipient.feature));
    assert.deepEqual(events.find(event => event.stage === 'handoff')?.handoff, {
      id: handoff.handoffId, status: 'completed', operation,
    });
    const initiatorView = await feedback.openActivity(initiator, {
      ...context, actor: { ...initiator.actor, actingAs: 'system' }, audience: 'internal',
    }).snapshot();
    assert.deepEqual(initiatorView.events, events);
    const reportRevision = (await runtime.participants.list(recipient))[0].reports.at(-1)?.wakeRevision;
    assert.ok(reportRevision);
    await runtime.participants.acknowledge(recipient, created.id, reportRevision);
    await runtime.participants.invoke(recipient, 'accept_delegation', { delegationId: created.id });
    assert.equal((await runtime.participants.list(recipient))[0].status, 'completed');
  });

test('prefill timeouts and ambiguous socket drops never grant the direct-tool fallback', () => {
  const failure = (code: string, message: string) => frameworkError({ code, message, kind: 'provider', source: 'fixture', retryable: false });
  assert.equal(isConfirmedCoordinatorOffline(failure('MODEL_RESPONSE_TIMEOUT', 'MODEL_RESPONSE_TIMEOUT')), false);
  assert.equal(isConfirmedCoordinatorOffline(failure('MODEL_PROVIDER_UNREACHABLE', '无法连接模型服务（ECONNRESET）')), false);
  assert.equal(isConfirmedCoordinatorOffline(failure('MODEL_PROVIDER_UNREACHABLE', '无法连接模型服务（ECONNREFUSED）')), true);
});

test('an unconfigured coordinator inherits the source model and warns on confirmed dedicated-model failure', { timeout: 15_000 }, async t => {
  const calls: string[] = [];
  const fixture = await coordinatorFixture(t, (body, response) => {
    calls.push(body.model);
    modelTool(response, 'report_delegation', { kind: 'delivery', text: `Delivered via ${body.model}` });
  });
  const offline = createServer();
  const closedAddress = await listen(offline);
  await new Promise<void>(resolve => offline.close(() => resolve()));
  await writeFixture(providersFile(fixture.dir), { providers: [
    fixture.provider,
    { id: 'dedicated', baseUrl: `${closedAddress}/v1`, models: ['configured'] },
  ] });
  const started = await fixture.start();
  const initial = await fixture.delivery(started.revision);
  assert.equal(initial.callerModelKey, 'fixture:caller-a');
  assert.equal(initial.reports.at(-1)?.text, 'Delivered via caller-a');
  assert.deepEqual(calls, ['caller-a']);

  await fixture.runtime.settings.bind(fixture.feature, 'dedicated:configured');
  fixture.selectCaller('fixture:caller-b');
  const instructed = await fixture.instruct(started.id, 'Proceed with the amended task.');
  const resumed = await fixture.delivery(instructed.revision);
  const fallback = { configuredModel: 'dedicated:configured', callerModelKey: 'fixture:caller-b' };
  assert.deepEqual(resumed.modelFallback, fallback);
  assert.equal(resumed.callerModelKey, 'fixture:caller-b');
  assert.deepEqual(calls, ['caller-a', 'caller-b']);
  const reminder = resumed.reports.find(report => report.kind === 'information');
  assert.match(reminder?.text ?? '', /dedicated:configured.*fixture:caller-b/);
  assert.equal(reminder?.wakeRevision, undefined);
  assert.ok(fixture.observed.some(event => event.type === 'tool-result' && event.tool === 'coordinator_model_fallback'
    && JSON.stringify(event.meta) === JSON.stringify(fallback)));
  assert.equal((await fixture.runtime.settings.status(fixture.feature)).availability, 'offline');
  assert.ok((await fixture.runtime.gateway.tools(fixture.identity)).some(tool => tool.name === 'start_delegation'));
});

test('the coordinator continues past 24 tools, restarts from its explicit checkpoint and honors refresh and clear',
  { timeout: 18_000 }, async t => {
    let workRequests = 0;
    let compactions = 0;
    let countAtStageHandoff = 0;
    const oldData = 'prior-raw-fixture-marker';
    const fixture = await coordinatorFixture(t, (body, response) => {
      if (!body.tools?.length) {
        compactions++;
        return modelText(response, 'Verified: the required schema matches the fixture. Preserve confirmed references.');
      }
      const context = body.messages.map(message => message.content).join('\n');
      assert.match(context, /fixture-resource/);
      assert.match(context, /Finish the isolated fixture/);
      if (context.includes('Change of direction')) {
        assert.doesNotMatch(context, /prior-raw-fixture-marker|Verified: the required schema/);
        return modelTool(response, 'report_delegation', { kind: 'delivery', text: 'Clean context delivered.' });
      }
      if (context.includes('Refresh the context')) {
        assert.doesNotMatch(context, /prior-raw-fixture-marker/);
        assert.match(context, /Verified: the required schema/);
        return modelTool(response, 'report_delegation', { kind: 'delivery', text: 'Refreshed context delivered.' });
      }
      workRequests++;
      if (workRequests <= 25) return modelTool(response, 'read_fixture_state', { resourceId: 'fixture-resource' });
      if (workRequests === 26) {
        assert.match(context, /Verified: the required schema/);
        countAtStageHandoff = workRequests;
        return modelTool(response, 'checkpoint_delegation_context', { nextStep: 'Record final fixture verification' });
      }
      assert.match(context, /Record final fixture verification/);
      modelTool(response, 'report_delegation', { kind: 'delivery', text: 'All stages delivered.' });
    }, { payload: oldData + 'x'.repeat(700) });
    const started = await fixture.start();
    const delivered = await fixture.delivery(started.revision);
    assert.equal(countAtStageHandoff, 26);
    assert.equal(delivered.toolResults.length, 25);
    assert.equal(delivered.contextSummary?.nextStep, 'Record final fixture verification');
    assert.ok((delivered.contextBaseRevision ?? 0) > started.revision);
    const beforeRefresh = compactions;
    const refresh = await fixture.instruct(started.id, 'Refresh the context', 'refresh');
    const refreshed = await fixture.delivery(refresh.revision);
    assert.equal(refreshed.reports.at(-1)?.text, 'Refreshed context delivered.');
    assert.ok(compactions > beforeRefresh);
    assert.equal(refreshed.commands.at(-1)?.contextMode, 'refresh');

    const clear = await fixture.instruct(started.id, 'Change of direction', 'clear');
    const cleared = await fixture.delivery(clear.revision);
    assert.equal(cleared.contextSummary, undefined);
    assert.equal(cleared.contextBaseRevision, refreshed.revision);
    assert.equal(cleared.resourceId, 'fixture-resource');
    assert.equal(cleared.toolResults.length, 25);
  });

test('automatic in-stage compaction checkpoints verified tool history without replaying calls',
  { timeout: 12_000 }, async t => {
    let actions = 0;
    let summaries = 0;
    const fixture = await coordinatorFixture(t, (body, response) => {
      if (body.messages.at(-1)?.content?.includes('整理委托各阶段已核实的事实')) {
        summaries++;
        return modelText(response, '本阶段已核验实际工具返回，保留关键回执与继续处理的边界。');
      }
      if (actions++ < 8) return modelTool(response, 'read_fixture_state', { resourceId: 'fixture-resource' });
      assert.ok(summaries > 0);
      modelTool(response, 'report_delegation', { kind: 'delivery', text: 'Compacted and delivered.' });
    }, { payload: '核验信息保留证据与版本。'.repeat(650) });
    const started = await fixture.start();
    const record = await fixture.delivery(started.revision);
    assert.equal(record.toolResults.length, 8);
    assert.match(record.contextSummary?.summary ?? '', /已核验实际工具返回/);
    assert.ok((record.contextBaseRevision ?? 0) > started.revision);
    assert.equal(record.reports.at(-1)?.text, 'Compacted and delivered.');
  });

interface ModelFixtureBody {
  model: string;
  messages: { role: string; content: string | null }[];
  tools?: unknown[];
}

async function listen(server: ReturnType<typeof createServer>) {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return `http://127.0.0.1:${address.port}`;
}

async function coordinatorFixture(t: import('node:test').TestContext,
  respond: (body: ModelFixtureBody, response: ServerResponse) => void, options?: { payload: string }) {
  const dir = await mkdtemp(path.join(os.tmpdir(), '4torm-coordinator-loop-'));
  let modelFailure: unknown;
  const server = createServer(async (request, response) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      respond(JSON.parse(Buffer.concat(chunks).toString()), response);
    } catch (error) { modelFailure = error; response.statusCode = 400; response.end('fixture failure'); }
  });
  const provider = { id: 'fixture', baseUrl: `${await listen(server)}/v1`, models: ['caller-a', 'caller-b'] };
  let runtime: ReturnType<typeof createFeatureDelegationRuntime> | undefined;
  t.after(async () => {
    await runtime?.dispose();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  });
  const owner = { agentId: 'season', sessionId: 'active-fixture-room' };
  const identity = { ...owner, role: 'monsoon' as const };
  const feature = 'fixture-scope';
  const tool = 'read_fixture_state';
  const mod: FeatureModule = {
    manifest: { id: feature, title: 'Fixture scope', version: 1,
      agentCapability: { id: feature, title: 'Fixture scope', route: 'Fixture', guidance: 'Verify fixture state' },
      methods: [{ id: 'read', kind: 'query', audiences: ['agent'], permission: 'observe', output: { mode: 'inline' },
        agentTool: { name: tool, description: 'Read fixture state' },
        inputSchema: { type: 'object', properties: { resourceId: { type: 'string' } }, required: ['resourceId'] } }] },
    handlers: { read: { parse: input => input, invoke: async (_context, input) => {
      assert.deepEqual(input, { resourceId: 'fixture-resource' });
      return { detail: options?.payload ?? 'fixture confirmed' };
    } } },
  };
  let selected = 'fixture:caller-a';
  const observed: ReActStreamEvent[] = [];
  const observations = new Map<string, CoordinatorObservationPort>([[feature, {
    async begin() { return { emit: event => observed.push(event), async finish() {} }; },
    changed() {},
  }]]);
  const service = runtime = createFeatureDelegationRuntime(dir, new CollaborationRouter([mod]), [
    { feature, instructions: '', actions: [tool], resourceForAction: () => input => (input as { resourceId?: string }).resourceId },
  ], [], [], observations, { async resolve(caller) {
    assert.deepEqual(caller, owner);
    return selected;
  } });
  await writeFixture(agentRegistryFile(dir), { season: { model: 'fixture:caller-a' } });
  await writeFixture(providersFile(dir), { providers: [provider] });
  let delegationId: string;
  return { dir, provider, runtime: service, identity, feature, observed, selectCaller(key: string) { selected = key; },
    async start() {
      const record = await service.gateway.invokeTool('start_delegation', {
        feature, objective: 'Finish the isolated fixture', access: 'inspect', resourceId: 'fixture-resource',
      }, identity) as DelegationRecord;
      delegationId = record.id;
      return record;
    },
    async instruct(id: string, text: string, contextMode?: 'refresh' | 'clear') {
      return await service.gateway.invokeTool('instruct_delegation', { delegationId: id, text, contextMode }, identity) as DelegationRecord;
    },
    async delivery(afterRevision: number) {
      const next = await service.engine.wait(owner, delegationId, { afterRevision, timeoutMs: 8_000 });
      assert.ifError(modelFailure);
      assert.equal(next.record.status, 'delivery', next.record.reports.at(-1)?.text);
      return next.record;
    },
  };
}

async function writeFixture(file: string, value: unknown) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(value));
}

async function eventually(condition: () => Promise<boolean>) {
  for (let attempt = 0; attempt < 150; attempt++) {
    if (await condition()) return;
    await delay(20);
  }
  assert.fail('timed out waiting for delegation state');
}

function modelTool(response: ServerResponse, name: string, args: unknown) {
  modelReply(response, { tool_calls: [{ index: 0, id: `call_${name}`, type: 'function',
    function: { name, arguments: JSON.stringify(args) } }] }, 'tool_calls');
}

function modelText(response: ServerResponse, content: string) {
  modelReply(response, { content }, 'stop');
}

function modelReply(response: ServerResponse, delta: unknown, reason: string) {
  response.setHeader('Content-Type', 'text/event-stream');
  response.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: reason }] })}\n\ndata: [DONE]\n\n`);
}
