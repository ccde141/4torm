import assert from 'node:assert/strict';
import test from 'node:test';
import { AgentCollaborationGateway, type AgentCollaborationIdentity, type CoordinatorAvailability } from './agent-gateway.js';
import { createAgentDelegationPort } from './delegation-tools.js';
import { CollaborationRouter } from './router.js';
import type { FeatureModule } from './contracts.js';

function feature(id: string, start: () => unknown): FeatureModule {
  return {
    manifest: {
      id, title: id, version: 1, operation: { inspect: true },
      agentCapability: { id, title: id, route: 'Call the feature.', guidance: 'Use its public entry.' },
      methods: [{
        id: 'start', kind: 'command', audiences: ['agent'], permission: 'execute',
        agentTool: { name: `start_${id}`, description: 'Start work' },
        inputSchema: { type: 'object' }, output: { mode: 'operation' },
      }],
    },
    handlers: { start: { parse: input => input, invoke: async () => start() } },
    operations: { inspect: async ({ operationId, runId }) => ({ operationId, runId, title: 'Work', status: 'running' }) },
  };
}

test('managed feature tools switch at enumeration and invocation, with scoped existing controls', async () => {
  let count = 0;
  let availability: CoordinatorAvailability = 'online';
  const mutations: unknown[] = [];
  const operation = { operationId: 'item-1', runId: 'run-1' };
  const area = feature('test_area', () => { count++; return operation; });
  area.manifest.methods.push({ ...area.manifest.methods[0], id: 'describe', kind: 'query', permission: 'observe',
    agentTool: { name: 'describe_test_area', description: 'Read work' }, output: { mode: 'inline' } });
  area.handlers.describe = { parse: input => input, invoke: async () => 'work' };
  const router = new CollaborationRouter([
    area,
    feature('neighbor', () => operation),
  ]);
  const gateway = new AgentCollaborationGateway(router, async agentId => {
    if (agentId === 'main') return { toolMode: 'all', tools: [] };
    return { toolMode: 'selected', tools: agentId === 'reader' ? ['describe_test_area'] : ['start_test_area'] };
  }, {
    features: ['test_area'], availability: async () => availability,
    coordinatorActions: () => new Set(['describe_test_area']),
    tools: [{ name: 'start_delegation', description: '', parameters: { properties: { feature: { type: 'string' } } } },
      { name: 'inspect_delegation', description: '', parameters: {} }],
    invoke: async (...args) => { mutations.push(args); return 'accepted'; },
  });
  const owner = { role: 'monsoon', agentId: 'main', sessionId: 'session-1' } as const;
  const names = async (identity: AgentCollaborationIdentity) => (await gateway.tools(identity)).map(tool => tool.name);
  assert.deepEqual((await names(owner)).filter(name => name.startsWith('start_')), ['start_neighbor', 'start_delegation']);
  const onlineGuide = await gateway.guideCatalog(owner);
  assert.deepEqual(onlineGuide.withheldFeatures, ['test_area']);
  assert.ok(!onlineGuide.catalog.some(tool => tool.name === 'start_test_area'));
  await assert.rejects(gateway.invokeTool('start_test_area', {}, owner), /未启用/);
  const start = (await gateway.tools(owner)).find(tool => tool.name === 'start_delegation')!;
  assert.deepEqual(start.parameters.properties, { feature: { type: 'string', enum: ['test_area'] } });
  assert.equal(await gateway.invokeTool('start_delegation', { feature: 'test_area' }, owner), 'accepted');
  assert.deepEqual((mutations[0] as unknown[])[3], { feature: 'test_area', scope: { access: 'inspect' }, actions: ['describe_test_area'] });
  const partial = { ...owner, agentId: 'reader' };
  assert.ok((await names(partial)).includes('start_delegation'));
  assert.ok(!(await names(partial)).includes('describe_test_area'));
  assert.equal(await gateway.canStartDelegation('test_area', partial), true);
  assert.equal(await gateway.canStartDelegation('test_area', partial, { access: 'configure', resourceId: 'work-1' }), false);
  await assert.rejects(gateway.invokeTool('start_delegation', { feature: 'test_area', access: 'configure' }, partial), /必须指定/);
  await assert.rejects(gateway.invokeTool('start_delegation', { feature: 'test_area', access: 'configure', resourceId: 'work-1' }, partial), /无法调用/);
  assert.equal(await gateway.canUseFeatureAction('test_area', 'describe_test_area', partial), false);
  assert.equal(await gateway.canUseFeatureAction('test_area', 'start_test_area', partial), false);
  await assert.rejects(gateway.invokeTool('start_delegation', { feature: 'neighbor' }, owner), /无法调用/);
  await assert.rejects(gateway.invokeTool('start_delegation', { feature: 'test_area' },
    { ...owner, agentId: 'disabled' }), /无法调用/);
  assert.ok((await names({ agentId: 'main' })).includes('start_test_area'));
  assert.ok(!(await names({ agentId: 'main' })).includes('inspect_delegation'));
  for (const state of ['unconfigured', 'offline'] as const) {
    availability = state;
    assert.ok((await names(owner)).includes('start_test_area'));
    assert.ok(!(await names(owner)).includes('start_delegation'));
    assert.ok((await gateway.guideCatalog(owner)).catalog.some(tool => tool.name === 'start_test_area'));
    assert.equal(await gateway.canUseFeatureAction('test_area', 'describe_test_area', partial), true);
    await gateway.invokeTool('start_test_area', {}, owner);
    await gateway.invokeTool('inspect_delegation', {}, owner);
  }
  assert.equal(count, 2);
  availability = 'unknown';
  assert.ok(!(await names(owner)).includes('start_test_area'));
  await assert.rejects(gateway.invokeTool('start_test_area', {}, owner), /未启用/);
  assert.equal(mutations.length, 3);
});

test('built-in coordinator requires its source grant, preserves frozen actions and enforces resource scope', async () => {
  const calls: unknown[] = [];
  const operation = { operationId: 'item-1', runId: 'run-1' };
  const area = feature('test_area', () => { calls.push('unexpected execution'); return operation; });
  const config = {
    ...area.manifest.methods[0], id: 'configure', permission: 'design' as const,
    agentTool: { name: 'configure_test_area', description: 'Configure work' },
  };
  area.manifest.methods.push(config);
  area.handlers.configure = { parse: input => input, invoke: async () => { calls.push('configure'); return operation; } };
  for (const [id, kind, permission] of [
    ['describe', 'query', 'observe'], ['list', 'query', 'observe'], ['unlisted', 'query', 'observe'],
    ['wrong_query', 'query', 'design'], ['wrong_command', 'command', 'observe'],
  ] as const) {
    area.manifest.methods.push({ ...config, id, kind, permission, output: { mode: 'inline' },
      agentTool: { name: `${id}_test_area`, description: 'Inspect work' } });
    area.handlers[id] = { parse: input => input, invoke: async () => id };
  }
  const router = new CollaborationRouter([
    area,
    feature('neighbor', () => { calls.push('wrong feature'); return operation; }),
  ]);
  const unexpected = async () => { throw new Error('Coordinator must not dispatch a delegation tool'); };
  let sourceTools = ['framework_capability_test_area'];
  const readOwner = async (agentId: string) => {
    assert.equal(agentId, 'main', 'must load the source Agent rather than a built-in coordinator entity');
    return { toolMode: 'selected' as const, tools: sourceTools };
  };
  const port = { features: ['test_area'], availability: async () => 'online' as const,
    coordinatorResource: (_feature: string, tool: string) => ['configure_test_area', 'describe_test_area'].includes(tool)
      ? (input: unknown) => (input as { resourceId?: string } | undefined)?.resourceId : undefined,
    tools: [{ name: 'start_delegation', description: '', parameters: {} }], invoke: unexpected };
  const actions = new Set(['configure_test_area', 'describe_test_area', 'list_test_area', 'start_test_area', 'start_neighbor',
    'wrong_query_test_area', 'wrong_command_test_area', 'start_delegation', 'inspect_operation', 'framework_status']);
  const gateway = new AgentCollaborationGateway(router, readOwner, { ...port, coordinatorActions: () => actions });
  const withoutPolicy = new AgentCollaborationGateway(router, readOwner, port);
  let current = true;
  const source = { agentId: 'main', sessionId: 'session-1' };
  const identity: AgentCollaborationIdentity = { role: 'coordinator', agentId: 'built-in:test_area',
    sessionId: 'session-1', coordinatorFeature: 'test_area', delegationId: 'delegation-1', generation: 1,
    delegationOwner: source, delegationScope: { access: 'configure', resourceId: 'work-1' }, delegationActions: [...actions],
    async assertCurrent() { if (!current) throw new Error('superseded'); calls.push('guard'); },
    async onOperation(feature, identity) { calls.push({ feature, ...identity }); } };
  const expectedNames = ['configure_test_area', 'describe_test_area'];
  assert.deepEqual((await gateway.tools(identity)).map(tool => tool.name), expectedNames);
  assert.deepEqual((await gateway.guideCatalog(identity)).catalog.map(tool => tool.name), expectedNames);
  assert.deepEqual(await withoutPolicy.tools(identity), []);
  await assert.rejects(withoutPolicy.invokeTool('configure_test_area', {}, identity), /未启用/);
  for (const tool of ['start_test_area', 'start_neighbor', 'unlisted_test_area', 'list_test_area',
    'wrong_query_test_area', 'wrong_command_test_area', 'inspect_operation']) {
    await assert.rejects(gateway.invokeTool(tool, { feature: 'test_area', ...operation }, identity), /未启用/);
  }
  await assert.rejects(gateway.invoke({ feature: 'test_area', method: 'start', input: {} }, identity), /未启用/);
  await assert.rejects(gateway.invokeTool('start_delegation', { feature: 'test_area' }, identity), /无法调用/);
  await assert.rejects(gateway.snapshot({}, identity), /未启用/);
  await assert.rejects(gateway.invokeTool('configure_test_area', { resourceId: 'another' }, identity), /未启用/);
  await assert.rejects(gateway.invokeTool('describe_test_area', {}, identity), /未启用/);
  assert.ok(!calls.includes('configure'));
  calls.length = 0;
  const input = { resourceId: 'work-1' };
  assert.equal(await gateway.invokeTool('describe_test_area', input, identity), 'describe');
  await gateway.invokeTool('configure_test_area', input, identity);
  assert.deepEqual(calls, ['guard', 'guard', 'guard', 'guard', 'configure', { feature: 'test_area', ...operation }]);
  sourceTools = ['describe_test_area'];
  assert.deepEqual((await gateway.tools(identity)).map(tool => tool.name), ['describe_test_area']);
  await assert.rejects(gateway.invokeTool('configure_test_area', input, identity), /未启用/);
  sourceTools = ['framework_capability_test_area'];
  const frozen = { ...identity, delegationActions: ['describe_test_area'] };
  await assert.rejects(gateway.invokeTool('configure_test_area', input, frozen), /未启用/);
  const inspected = { ...identity, delegationScope: { access: 'inspect' as const } };
  assert.deepEqual((await gateway.tools(inspected)).map(tool => tool.name), ['describe_test_area', 'list_test_area']);
  await assert.rejects(gateway.invokeTool('configure_test_area', input, inspected), /未启用/);
  current = false;
  await assert.rejects(gateway.invokeTool('configure_test_area', input, identity), /superseded/);
  assert.equal(calls.filter(item => item === 'configure').length, 1);
});

test('organization grants separately authorize creation and execution and enforce the bound workshop', async () => {
  const operation = { operationId: 'work-1', runId: 'run-1' };
  const calls: string[] = [];
  const area = feature('test_area', () => { calls.push('start'); return operation; });
  for (const [id, kind, permission] of [
    ['list', 'query', 'observe'], ['configure', 'command', 'design'], ['create', 'command', 'design'],
  ] as const) {
    area.manifest.methods.push({ ...area.manifest.methods[0], id, kind, permission,
      agentTool: { name: `${id}_test_area`, description: id }, output: { mode: 'inline' } });
    area.handlers[id] = { parse: input => input, invoke: async () => { calls.push(id); return id; } };
  }
  area.handlers.create = {
    parse(input) {
      if (!input || typeof input !== 'object' || !('title' in input) || typeof input.title !== 'string') {
        throw new Error('the title is required');
      }
      return input;
    },
    async invoke() { calls.push('create'); return { resourceId: 'work-1' }; },
  };
  const source = { agentId: 'organizer', sessionId: 'session-1' };
  const monsoon = { ...source, role: 'monsoon' as const };
  const scope: { access: 'organize'; resourceId?: string } = { access: 'organize' };
  const resourceId = (input: unknown) => input && typeof input === 'object'
    && 'resourceId' in input && typeof input.resourceId === 'string' ? input.resourceId : undefined;
  let sourceTools = ['framework_capability_test_area'];
  const registered = new Set(area.manifest.methods.map(method => method.agentTool!.name));
  const gateway = new AgentCollaborationGateway(new CollaborationRouter([area]), async () => ({
    toolMode: 'selected', tools: sourceTools,
  }), {
    features: ['test_area'], availability: async () => 'online',
    coordinatorActions: () => registered,
    coordinatorResource: (_feature, tool) => tool === 'start_test_area' || tool === 'configure_test_area' ? resourceId : undefined,
    coordinatorOrganization: () => ({ unscopedQueries: ['list_test_area'], create: { action: 'create_test_area', resourceId } }),
    tools: [{ name: 'start_delegation', description: '', parameters: {} }],
    async invoke(_tool, _input, _identity, grant) { return grant?.actions; },
  });
  const grants = (options?: { allowExecution?: boolean; allowCreate?: boolean }) =>
    gateway.delegationActions('test_area', monsoon, scope, options);
  const start = (fields: Record<string, unknown>) => gateway.invokeTool('start_delegation', {
    feature: 'test_area', objective: 'Organize work', access: 'organize', ...fields,
  }, monsoon);
  assert.deepEqual(await grants(), new Set(['list_test_area', 'configure_test_area']));
  assert.deepEqual(await grants({ allowExecution: true }), new Set(['list_test_area', 'configure_test_area', 'start_test_area']));
  assert.deepEqual(await grants({ allowCreate: true }), new Set(['list_test_area', 'configure_test_area', 'create_test_area']));
  const authorized = await grants({ allowExecution: true, allowCreate: true });
  assert.deepEqual(authorized, registered);
  const execution = await start({ allowExecution: 'true' });
  assert.deepEqual(execution, await start({ allowExecution: true }));
  assert.deepEqual(new Set(execution as string[]), new Set(['list_test_area', 'configure_test_area', 'start_test_area']));
  assert.deepEqual(await start({ allowExecution: 'false', allowCreate: 'false' }), await start({}));
  await assert.rejects(start({ allowExecution: 'yes' }), /allowExecution/);
  await assert.rejects(start({ allowCreate: 'on' }), /allowCreate/);

  sourceTools = ['list_test_area', 'configure_test_area'];
  for (const flags of [{ allowExecution: true }, { allowCreate: true },
    { allowExecution: 'true' }, { allowCreate: 'true' }]) {
    await assert.rejects(start(flags), /无法调用/);
  }
  sourceTools = ['framework_capability_test_area'];
  for (const allowCreate of [true, 'true']) {
    await assert.rejects(start({ resourceId: 'work-1', allowCreate }), /不能新建资源/);
  }

  let reserved = false;
  const identity: AgentCollaborationIdentity = {
    role: 'coordinator', agentId: 'coordinator:test_area', coordinatorFeature: 'test_area',
    delegationId: 'delegation-1', generation: 1, delegationOwner: source, delegationScope: scope,
    delegationActions: [...authorized], async assertCurrent() {},
    async reserveResourceCreation() { assert.equal(reserved, false); reserved = true; calls.push('reserve'); },
    async bindCreatedResource(id) { assert.equal(reserved, true); scope.resourceId = id; calls.push('bind'); },
  };
  await assert.rejects(gateway.invokeTool('configure_test_area', { resourceId: 'work-1' }, identity), /未启用/);
  await assert.rejects(gateway.invokeTool('start_test_area', { resourceId: 'work-1' }, identity), /未启用/);
  await assert.rejects(gateway.invokeTool('create_test_area', {}, identity));
  assert.deepEqual(calls, []);
  assert.equal(await gateway.invokeTool('list_test_area', {}, identity), 'list');
  assert.deepEqual(await gateway.invokeTool('create_test_area', { title: 'New team' }, identity), { resourceId: 'work-1' });
  assert.equal(scope.resourceId, 'work-1');
  await assert.rejects(gateway.invokeTool('create_test_area', { title: 'Second team' }, identity), /未启用/);
  await assert.rejects(gateway.invokeTool('start_test_area', { resourceId: 'another' }, identity), /未启用/);
  await assert.rejects(gateway.invokeTool('configure_test_area', { resourceId: 'another' }, identity), /未启用/);
  assert.equal(await gateway.invokeTool('list_test_area', {}, identity), 'list');
  assert.equal(await gateway.invokeTool('configure_test_area', { resourceId: 'work-1' }, identity), 'configure');
  assert.deepEqual(await gateway.invokeTool('start_test_area', { resourceId: 'work-1' }, identity), operation);
  assert.deepEqual(calls, ['list', 'reserve', 'create', 'bind', 'list', 'configure', 'start']);
});

test('observation-only delegation limits direct queries and resolves granted interventions to their owning resource', async () => {
  const operation = { operationId: 'work-1', runId: 'run-1' };
  const area = feature('test_area', () => operation);
  for (const [id, kind, permission] of [
    ['list', 'query', 'observe'], ['details', 'query', 'observe'],
    ['stop', 'command', 'intervene'], ['force', 'command', 'intervene'], ['reset', 'command', 'administer'],
  ] as const) {
    area.manifest.methods.push({ ...area.manifest.methods[0], id, kind, permission,
      agentTool: { name: `${id}_test_area`, description: id }, output: { mode: 'inline' } });
    area.handlers[id] = { parse: input => input, invoke: async () => id };
  }
  const registered = new Set(area.manifest.methods.map(method => method.agentTool!.name));
  const resolver = async (input: unknown) => {
    const value = input as { executionId?: string; resourceId?: string };
    if (value.executionId) return value.executionId === 'run-1' ? 'work-1' : undefined;
    return value.resourceId;
  };
  const gateway = new AgentCollaborationGateway(new CollaborationRouter([area]), async () => ({ toolMode: 'all', tools: [] }), {
    features: ['test_area'], availability: async () => 'unknown', coordinatorActions: () => registered,
    monsoonQueries: () => new Set(['list_test_area']), coordinatorResource: () => resolver,
    monsoonQueryGuard: (_feature, tool, input) => tool !== 'list_test_area'
      || !(input && typeof input === 'object' && 'resourceId' in input),
    coordinatorOrganization: () => ({ unscopedQueries: ['list_test_area'], interventions: ['stop_test_area'] }),
    tools: [], async invoke() { throw new Error('unused'); },
  }, new Set(['test_area']));
  const source = { agentId: 'season', sessionId: 'season-1' };
  const monsoon = { ...source, role: 'monsoon' as const };
  assert.ok((await gateway.tools(monsoon)).some(tool => tool.name === 'list_test_area'));
  assert.ok(!(await gateway.tools(monsoon)).some(tool => tool.name === 'details_test_area'));
  assert.equal(await gateway.canUseFeatureAction('test_area', 'details_test_area', monsoon), false);
  await assert.rejects(gateway.invokeTool('details_test_area', {}, monsoon), /仅可查询/);
  assert.equal(await gateway.invokeTool('list_test_area', {}, monsoon), 'list');
  await assert.rejects(gateway.invokeTool('list_test_area', { resourceId: 'work-1' }, monsoon), /仅可查询/);

  const grant = (scope: 'organize' | 'configure', allowExecution?: boolean) =>
    gateway.delegationActions('test_area', monsoon, { access: scope, resourceId: 'work-1' }, { allowExecution });
  assert.ok(!(await grant('organize')).has('stop_test_area'));
  const configured = { access: 'configure' as const, resourceId: 'work-1' };
  assert.ok((await grant('configure', true)).has('stop_test_area'));
  assert.ok(!(await grant('configure', true)).has('reset_test_area'));
  assert.ok((await gateway.delegationActions('test_area', monsoon, configured, { allowAdminister: true })).has('reset_test_area'));
  assert.ok(!(await gateway.delegationActions('test_area', monsoon, { access: 'inspect' }, { allowAdminister: true })).has('reset_test_area'));
  const actions = await grant('organize', true);
  assert.ok(actions.has('stop_test_area'));
  assert.ok(!actions.has('force_test_area'));
  const coordinator: AgentCollaborationIdentity = {
    role: 'coordinator', agentId: 'coordinator:test_area', coordinatorFeature: 'test_area',
    delegationId: 'delegation-1', generation: 1, delegationOwner: source,
    delegationScope: { access: 'organize', resourceId: 'work-1' }, delegationActions: [...actions],
    async assertCurrent() {},
  };
  assert.equal(await gateway.invokeTool('stop_test_area', { executionId: 'run-1' }, coordinator), 'stop');
  await assert.rejects(gateway.invokeTool('stop_test_area', { executionId: 'other-run', resourceId: 'work-1' }, coordinator), /未启用/);
  assert.equal(await gateway.invokeTool('list_test_area', {}, coordinator), 'list');
  await assert.rejects(gateway.invokeTool('list_test_area', { resourceId: 'work-2' }, coordinator), /未启用/);
});

test('wait tool preserves actionable report identities within the text tool output budget', async () => {
  const owner = { role: 'monsoon', agentId: 'main', sessionId: 'session-1' } as const;
  const record = { id: 'delegation-1', status: 'question', revision: 4, feature: 'test_area', reports: [
    { kind: 'information', id: 'info', text: 'Progress', revision: 2, receiptIds: [] },
    { kind: 'question', id: 'ask', text: 'Very long question. '.repeat(1_200), revision: 4, wakeRevision: 4,
      receiptIds: ['receipt-1'] },
  ] };
  const unavailable = async () => { throw new Error('unexpected service call'); };
  const port = createAgentDelegationPort({ features: ['test_area'], availability: async () => 'online',
    service: { create: unavailable, inspect: unavailable, instruct: unavailable, list: unavailable,
      pause: unavailable, resume: unavailable, accept: unavailable,
      wait: async (owner, id, query) => {
        assert.deepEqual(owner, { agentId: 'main', sessionId: 'session-1' });
        assert.equal(id, 'delegation-1');
        assert.equal(query.afterRevision, 1);
        return { record, wake: true, timedOut: false };
      } } });
  const result = await port.invoke('wait_delegation', { delegationId: 'delegation-1', afterRevision: '1' }, owner);
  const serialized = JSON.stringify(result);
  assert.ok(serialized.length < 6_000);
  const projected = JSON.parse(serialized);
  assert.deepEqual(projected.record.reports.map((report: { id: string }) => report.id), ['ask']);
  assert.deepEqual(projected.record.reports[0].receiptIds, ['receipt-1']);
  assert.equal(projected.truncated, true);
});

test('delegation tool adapter persists the trusted grant and forwards only validated handoff inputs owned by the session', async () => {
  const owner = { agentId: 'main', sessionId: 'session-1' };
  const identity = { ...owner, role: 'monsoon' as const, signal: new AbortController().signal };
  const created: unknown[] = [];
  const prepared: unknown[] = [];
  const handedOff: unknown[] = [];
  const area = feature('test_area', () => { throw new Error('unexpected start'); });
  area.manifest.methods.push({ ...area.manifest.methods[0], id: 'configure', kind: 'command', permission: 'design',
    agentTool: { name: 'configure_test_area', description: 'Configure work' }, output: { mode: 'inline' } });
  area.handlers.configure = { parse: input => input, invoke: async () => 'configured' };
  const record = { id: 'delegation-1', status: 'waiting', revision: 4, feature: 'test_area', reports: [], handoffs: [
    { handoffId: 'handoff-1', source: { feature: 'test_area', receiptId: 'receipt-1' },
      target: { feature: 'receiver', resourceId: 'resource-2' }, status: 'running' },
  ] };
  const unavailable = async () => { throw new Error('unexpected service call'); };
  const port = createAgentDelegationPort({
    features: ['test_area'], availability: async () => 'online', coordinatorActions: () => new Set(['configure_test_area']),
    coordinatorResource: () => input => (input as { resourceId?: string } | null)?.resourceId,
    service: {
      pause: unavailable, resume: unavailable, accept: unavailable, instruct: unavailable, list: unavailable, wait: unavailable,
      async create(...args) { created.push(args); return { ...record, ...args[1] }; },
      async inspect(actor, id) {
        if (actor.sessionId !== owner.sessionId || id !== record.id) throw new Error('record unavailable');
        return record;
      },
    },
    async prepareArtifact(...args) { prepared.push(args); return { receiptId: 'receipt-1' }; },
    async handoff(...args) { handedOff.push(args); return { state: 'running' }; },
  });
  const gateway = new AgentCollaborationGateway(new CollaborationRouter([area]), async () => ({ toolMode: 'all', tools: [] }), port);
  const start = { feature: 'test_area', objective: 'Configure the record', access: 'configure', resourceId: 'resource-1' };
  await assert.rejects(port.invoke('start_delegation', start, identity), /无法调用/);
  await assert.rejects(gateway.invokeTool('start_delegation', { ...start, actions: ['start_test_area'] }, identity), /参数无效/);
  assert.deepEqual(await gateway.invokeTool('start_delegation', start, identity), {
    id: record.id, feature: record.feature, status: record.status, revision: record.revision,
    objective: start.objective, access: 'configure', resourceId: start.resourceId,
  });
  assert.deepEqual(created, [[owner, { ...start, actions: ['configure_test_area'] }]]);
  assert.ok((await gateway.tools(identity)).every(tool => tool.name !== 'handoff_delegation' || tool.managedBy === 'delegation'));
  assert.deepEqual(await gateway.invokeTool('prepare_delegation_artifact', { delegationId: record.id, revision: 0 }, identity),
    { receiptId: 'receipt-1' });
  assert.deepEqual(prepared, [[owner, record.id, '0']]);
  const action = { delegationId: record.id, handoffId: 'handoff-1', receiptId: 'receipt-1',
    targetFeature: 'receiver', targetResourceId: 'resource-2' };
  await assert.rejects(gateway.invokeTool('handoff_delegation', { ...action, targetFeature: '../receiver' }, identity), /参数无效/);
  await assert.rejects(gateway.invokeTool('handoff_delegation', action, { ...identity, sessionId: 'wrong' }), /unavailable/);
  assert.deepEqual(await gateway.invokeTool('handoff_delegation', action, identity), { state: 'running' });
  assert.deepEqual(handedOff, [[owner, action, identity.signal]]);
  const inspected = await gateway.invokeTool('inspect_delegation', { delegationId: record.id }, identity) as {
    handoffCount: number; handoffs: Array<{ handoffId: string; status: string }>;
  };
  assert.equal(inspected.handoffCount, 1);
  assert.equal(inspected.handoffs[0].handoffId, action.handoffId);
  assert.equal(inspected.handoffs[0].status, 'running');
});
