import assert from 'node:assert/strict';
import test from 'node:test';
import { CollaborationRouter } from './router.js';
import { AgentCollaborationGateway, type AgentCapabilityConfig } from './agent-gateway.js';
import { createTradewindModule } from '../../modules/tradewind/public.js';
import type { FeatureModule, ObservationPage } from './contracts.js';
import { FrameworkError } from '../shared/framework-error.js';

test('Agent 工具在执行时重新检查配置并保留 Agent 与会话身份', async () => {
  let received: { actorId?: string; requestId?: string } = {};
  let active = false;
  const module = createTradewindModule({
    source: { snapshots: async () => active ? [{
      operationId: 'wf-1', title: '发布', status: 'running', runId: 'exec-1',
    }] : [] },
    commands: {
      start: async (_input, actor) => {
        received = { actorId: actor.id, requestId: actor.sessionId };
        active = true;
        return receipt();
      },
      stop: async () => ({ stopped: true, executionId: 'exec-1' }),
      submitHumanGate: async input => ({ accepted: true, nodeId: input.nodeId }),
    },
  });
  const gateway = new AgentCollaborationGateway(new CollaborationRouter([module]), async () => ({
    toolMode: 'selected', tools: ['start_workflow'],
  }));
  await gateway.invoke({ feature: 'tradewind', method: 'startWorkflow',
    input: { workflowId: 'wf-1' },
  }, { agentId: 'agent-a', sessionId: 'session-a' });
  assert.deepEqual(received, { actorId: 'agent-a', requestId: 'session-a' });
});

test('Agent 关闭工具后旧上下文的调用被中心门控拒绝', async () => {
  const module = createTradewindModule({
    source: { snapshots: async () => [] }, commands: {} as never,
  });
  const gateway = new AgentCollaborationGateway(new CollaborationRouter([module]), async () => ({
    toolMode: 'selected', tools: [],
  }));
  await assert.rejects(() => gateway.invoke({ feature: 'tradewind', method: 'startWorkflow',
    input: { workflowId: 'wf-1' },
  }, { agentId: 'agent-a', sessionId: 'session-a' }), error =>
    (error as { data?: { code?: string } }).data?.code === 'CAPABILITY_DISABLED');
});

test('Agent 能力定义由模块清单生成并按当前配置过滤', async () => {
  const module = createTradewindModule({
    source: { snapshots: async () => [] }, commands: {} as never,
  });
  const selected = new AgentCollaborationGateway(new CollaborationRouter([module]), async () => ({
    toolMode: 'selected', tools: ['start_workflow'],
  }));
  const definitions = await selected.tools({ agentId: 'agent-a', sessionId: 'session-a' });
  assert.equal(definitions.length, 1);
  const { frameworkCapability, ...definition } = definitions[0]!;
  assert.equal(frameworkCapability?.id, 'tradewind');
  assert.equal(frameworkCapability?.title, '信风工作流');
  assert.match(frameworkCapability?.guidance ?? '', /DAG/);
  const start = module.manifest.methods.find(method => method.id === 'startWorkflow')!;
  assert.deepEqual(definition, { ...start.agentTool, parameters: start.inputSchema });
  assert.match(definition.description, /manual.*auto/);

  const disabled = new AgentCollaborationGateway(new CollaborationRouter([module]), async () => ({
    toolMode: 'selected', tools: [],
  }));
  assert.deepEqual(await disabled.tools({ agentId: 'agent-a' }), []);
});

test('Agent 可按工具名调用唯一的模块入口', async () => {
  let workflowId = '';
  let active = false;
  const module = createTradewindModule({
    source: { snapshots: async () => active ? [{
      operationId: 'wf-1', title: '发布', status: 'running', runId: 'exec-1',
    }] : [] },
    commands: {
      start: async input => {
        workflowId = input.workflowId;
        active = true;
        return receipt();
      },
    } as never,
  });
  const gateway = new AgentCollaborationGateway(new CollaborationRouter([module]), async () => ({
    toolMode: 'selected', tools: ['start_workflow'],
  }));
  await gateway.invokeTool('start_workflow', { workflowId: 'wf-1' }, {
    agentId: 'agent-a', sessionId: 'session-a',
  });
  assert.equal(workflowId, 'wf-1');
});

test('Agent 调用所需工具由模块清单决定，不能由调用方替换', async () => {
  const module = createTradewindModule({
    source: { snapshots: async () => [] }, commands: {} as never,
  });
  const gateway = new AgentCollaborationGateway(new CollaborationRouter([module]), async () => ({
    toolMode: 'selected', tools: ['read_file'],
  }));
  await assert.rejects(() => gateway.invoke({
    feature: 'tradewind', method: 'startWorkflow', input: { workflowId: 'wf-1' },
  }, { agentId: 'agent-a', sessionId: 'session-a' }), error =>
    (error as { data?: { code?: string } }).data?.code === 'CAPABILITY_DISABLED');
});

test('没有声明 Agent 工具归属的底层调用口不会被网关开放', async () => {
  const module = createTradewindModule({
    source: { snapshots: async () => [] }, commands: {} as never,
  });
  const gateway = new AgentCollaborationGateway(new CollaborationRouter([module]), async () => ({
    toolMode: 'all', tools: [],
  }));
  await assert.rejects(() => gateway.invoke({
    feature: 'tradewind', method: 'readNodeStatuses', input: {},
  }, { agentId: 'agent-a', sessionId: 'session-a' }), error =>
    (error as { data?: { code?: string } }).data?.code === 'FEATURE_AGENT_METHOD_UNAVAILABLE');
});

test('Agent 能力清单只展示具备固定工具归属的高层调用口', () => {
  const module = createTradewindModule({
    source: { snapshots: async () => [] }, commands: {} as never,
  });
  const router = new CollaborationRouter([module]);
  const manifests = router.listManifests({
    actor: { type: 'agent', id: 'agent-a', actingAs: 'human' }, audience: 'agent',
    enabledFeatures: new Set(['tradewind']), permissions: new Set([
      'observe', 'execute', 'intervene',
    ]), requestId: 'session-a',
  });
  assert.deepEqual(manifests[0]?.methods.map(method => method.id),
    ['startWorkflow', 'stopWorkflow', 'abortNodeRound', 'pauseNodeRound', 'resumeNodeRound', 'abortMeetingRound', 'sendNodeMessage']);
  assert.equal(manifests[0]?.methods[0]?.agentTool?.name, 'start_workflow');
  assert.equal(manifests[0]?.methods.find(method => method.id === 'sendNodeMessage')?.agentTool?.name, 'message_workflow_node');
  assert.equal(manifests[0]?.methods.some(method => method.id === 'submitHumanGate'), false);
});

test('framework_status 随功能区开关过滤状态并保留旧版逐项授权与全选模式', async () => {
  let observations = 0;
  const module = createTradewindModule({
    source: { snapshots: async () => {
      observations++;
      return [{ operationId: 'workflow-1', title: '发布', status: 'running', runId: 'exec-1' }];
    } },
    commands: {} as never,
  });
  let config: AgentCapabilityConfig = { toolMode: 'selected', tools: ['framework_capability_tradewind'] };
  const gateway = new AgentCollaborationGateway(new CollaborationRouter([module]), async () => config);
  const identity = { agentId: 'agent-a', sessionId: 'session-a' };
  const readStatus = () => gateway.snapshot({
    view: 'summary', limit: 10, maxTextChars: 2_000, maxTextLines: 40,
  }, identity);
  const snapshot = await readStatus();
  assert.equal(snapshot.features[0]?.id, 'tradewind');
  assert.equal(snapshot.features[0]?.observation?.items[0]?.runId, 'exec-1');
  assert.equal(observations, 1);

  config = { toolMode: 'selected', tools: ['framework_capability_cyclone', 'framework_status'] };
  assert.deepEqual((await readStatus()).features, []);
  assert.equal(observations, 1);

  config = { toolMode: 'selected', tools: ['start_workflow'] };
  assert.equal((await readStatus()).features[0]?.id, 'tradewind');
  const legacyTools = await gateway.tools(identity);
  assert.deepEqual(legacyTools.map(tool => tool.name), ['start_workflow']);

  config = { toolMode: 'selected', tools: ['framework_capability_tradewind'] };
  const groupTools = await gateway.tools(identity);
  assert.ok(groupTools.some(tool => tool.name === 'stop_workflow'));

  config = { toolMode: 'all', tools: [] };
  assert.equal((await readStatus()).features[0]?.id, 'tradewind');
});

test('季风自检始终参与状态总览，失败或截断计入 completeness', async () => {
  let config: AgentCapabilityConfig = { toolMode: 'selected', tools: [] };
  let sourceHealth: 'healthy' | 'truncated' | 'failed' = 'healthy';
  const monsoon = observationFixture('monsoon', page => {
    if (sourceHealth === 'failed') throw new Error('private fixture diagnostic');
    return sourceHealth === 'truncated' ? { ...page, truncated: true, nextCursor: 'fixture-next' } : page;
  });
  const gateway = new AgentCollaborationGateway(new CollaborationRouter([
    monsoon, observationFixture('tradewind'), observationFixture('cyclone'),
  ]), async () => config);
  const identity = { agentId: 'agent-a', sessionId: 'monsoon-session', role: 'monsoon' } as const;
  const readStatus = () => gateway.snapshot({ view: 'summary' }, identity);
  const first = await readStatus();
  assert.deepEqual(first.features.map(feature => feature.id), ['monsoon']);
  assert.equal(first.features[0]?.observation?.items[0]?.status, 'failed');
  assert.equal(first.completeness, 'complete', 'a known failed run remains a complete observation');
  assert.deepEqual(await gateway.tools(identity), [], 'own observations do not enable central tools on their own');
  await assert.rejects(gateway.invokeTool('inspect_operation', {
    feature: 'monsoon', operationId: 'monsoon-session', runId: 'monsoon-run',
  }, identity), isCapabilityDisabled);

  config = { toolMode: 'selected', tools: ['framework_capability_convection'] };
  assert.deepEqual(await gateway.tools(identity), [], 'a grant for an unregistered feature does not expose tools');

  config = { toolMode: 'selected', tools: ['framework_capability_tradewind'] };
  sourceHealth = 'truncated';
  const truncated = await readStatus();
  assert.deepEqual(truncated.features.map(feature => feature.id), ['monsoon', 'tradewind']);
  assert.equal(truncated.features[0]?.observation?.truncated, true);
  assert.equal(truncated.completeness, 'partial');

  sourceHealth = 'failed';
  const failed = await readStatus();
  assert.equal(failed.features[0]?.observationFailure?.code, 'FEATURE_OBSERVATION_FAILED');
  assert.equal(failed.features[1]?.observation?.items[0]?.runId, 'tradewind-run');
  assert.equal(failed.completeness, 'partial');
  assert.doesNotMatch(JSON.stringify(failed), /private fixture diagnostic/);

  config = { toolMode: 'all', tools: [] };
  sourceHealth = 'healthy';
  assert.deepEqual((await readStatus()).features.map(feature => feature.id), ['monsoon', 'tradewind', 'cyclone']);
});

test('协调工具枚举和调用都只承认季风及本 Agent 启用的功能区', async () => {
  let config: AgentCapabilityConfig = { toolMode: 'selected', tools: ['framework_capability_tradewind'] };
  const gateway = new AgentCollaborationGateway(new CollaborationRouter([
    observationFixture('monsoon'), observationFixture('tradewind'), observationFixture('cyclone'),
  ]), async () => config);
  const identity = { agentId: 'agent-a', sessionId: 'monsoon-session', role: 'monsoon' } as const;
  const coordinates = (feature: string) => ({
    feature, operationId: `${feature}-session`, runId: `${feature}-run`,
  });
  const tools = await gateway.tools(identity);
  assert.equal(tools.length, 4);
  for (const tool of tools) {
    const properties = tool.parameters.properties as { feature: { enum: string[] } };
    assert.deepEqual(properties.feature.enum, ['monsoon', 'tradewind'], tool.name);
  }
  for (const tool of ['inspect_operation', 'wait_operation']) {
    const own = await gateway.invokeTool(tool, coordinates('monsoon'), identity) as { status: string; timedOut?: boolean };
    assert.equal(own.status, 'failed');
    if (tool === 'wait_operation') assert.equal(own.timedOut, false);
    await assert.rejects(gateway.invokeTool(tool, coordinates('cyclone'), identity), isCapabilityDisabled);
  }

  config = { toolMode: 'selected', tools: ['inspect_operation'] };
  const explicit = await gateway.tools(identity);
  assert.deepEqual(explicit.map(tool => tool.name), ['inspect_operation']);
  const properties = explicit[0]!.parameters.properties as { feature: { enum: string[] } };
  assert.deepEqual(properties.feature.enum, ['monsoon']);
  await assert.rejects(gateway.invokeTool('inspect_operation', coordinates('tradewind'), identity), isCapabilityDisabled);
  await assert.rejects(gateway.invokeTool('wait_operation', coordinates('monsoon'), identity), isCapabilityDisabled);
});

test('Agent 可用中心工具精确读取一个运行句柄且仍受当前工具开关约束', async () => {
  const module = createTradewindModule({
    source: { snapshots: async () => [{
      operationId: 'wf-1', title: '发布', status: 'running', runId: 'exec-1',
    }] }, commands: {} as never,
  });
  const enabled = new AgentCollaborationGateway(new CollaborationRouter([module]), async () => ({
    toolMode: 'selected', tools: ['inspect_operation', 'start_workflow'],
  }));
  assert.equal((await enabled.tools({ agentId: 'agent-a' }))
    .some(tool => tool.name === 'inspect_operation'), true);
  assert.deepEqual(await enabled.invokeTool('inspect_operation', {
    feature: 'tradewind', operationId: 'wf-1', runId: 'exec-1',
  }, { agentId: 'agent-a', sessionId: 'session-a' }), {
    feature: 'tradewind', operationId: 'wf-1', runId: 'exec-1',
    title: '发布', status: 'running',
  });

  const disabled = new AgentCollaborationGateway(new CollaborationRouter([module]), async () => ({
    toolMode: 'selected', tools: [],
  }));
  await assert.rejects(() => disabled.invokeTool('inspect_operation', {
    feature: 'tradewind', operationId: 'wf-1', runId: 'exec-1',
  }, { agentId: 'agent-a' }), error =>
    (error as { data?: { code?: string } }).data?.code === 'CAPABILITY_DISABLED');
});

test('Agent 用中心等待工具在状态变化后自动恢复且无需轮询', async () => {
  let status: 'running' | 'completed' = 'running';
  let notify = () => undefined;
  const module = createTradewindModule({
    source: {
      snapshots: async () => [{
        operationId: 'wf-1', title: '发布', status, runId: 'exec-1',
      }],
      subscribe: (_identity, listener) => {
        notify = listener;
        return () => undefined;
      },
    },
    commands: {} as never,
  });
  const gateway = new AgentCollaborationGateway(new CollaborationRouter([module]), async () => ({
    toolMode: 'selected', tools: ['wait_operation', 'start_workflow'],
  }));
  const waiting = gateway.invokeTool('wait_operation', {
    feature: 'tradewind', operationId: 'wf-1', runId: 'exec-1', timeoutMs: 1_000,
  }, { agentId: 'agent-a', sessionId: 'session-a' });
  await new Promise(resolve => setImmediate(resolve));
  status = 'completed';
  notify();
  assert.deepEqual(await waiting, {
    feature: 'tradewind', operationId: 'wf-1', runId: 'exec-1',
    title: '发布', status: 'completed', timedOut: false,
  });
});

test('运行记录工具受 Agent 当前开关约束', async () => {
  const module = createTradewindModule({
    source: { snapshots: async () => [] }, commands: {} as never,
  });
  module.manifest.operation!.records = true;
  module.records = { list: async () => [], read: async () => null };
  const router = new CollaborationRouter([module]);
  const enabled = new AgentCollaborationGateway(router, async () => ({
    toolMode: 'selected', tools: ['find_operation_records', 'start_workflow'],
  }));
  assert.equal((await enabled.tools({ agentId: 'main' }))
    .some(tool => tool.name === 'find_operation_records'), true);
  assert.deepEqual(await enabled.invokeTool('find_operation_records', {
    feature: 'tradewind',
  }, { agentId: 'main' }), { feature: 'tradewind', items: [], truncated: false });
  const disabled = new AgentCollaborationGateway(router, async () => ({
    toolMode: 'selected', tools: [],
  }));
  await assert.rejects(disabled.invokeTool('find_operation_records', {
    feature: 'tradewind',
  }, { agentId: 'main' }), error =>
    (error as { data?: { code?: string } }).data?.code === 'CAPABILITY_DISABLED');
});

test('功能岛不能占用中心协调工具名称', () => {
  const module = createTradewindModule({
    source: { snapshots: async () => [] }, commands: {} as never,
  });
  module.manifest.methods.find(method => method.agentTool)!.agentTool = {
    name: 'inspect_operation', description: '冲突工具',
  };
  assert.throws(() => new AgentCollaborationGateway(
    new CollaborationRouter([module]), async () => ({ toolMode: 'all', tools: [] }),
  ), error => (error as { data?: { code?: string } }).data?.code === 'COORDINATION_TOOL_DUPLICATE');
});

function receipt() {
  return { workflowId: 'wf-1', workflowName: '发布', executionId: 'exec-1', status: 'running' as const };
}

function isCapabilityDisabled(error: unknown) {
  return error instanceof FrameworkError && error.data.code === 'CAPABILITY_DISABLED';
}

function observationFixture(feature: string, project: (page: ObservationPage) => ObservationPage = page => page): FeatureModule {
  const fact = {
    operationId: `${feature}-session`, runId: `${feature}-run`, title: feature, status: 'failed' as const,
  };
  return {
    manifest: { id: feature, version: 1, title: feature, methods: [],
      observation: { permission: 'observe', audiences: ['agent'], views: ['summary'], budget: {
        items: { default: 10, max: 20 }, events: { default: 10, max: 20 },
        textChars: { default: 2_000, max: 4_000 }, textLines: { default: 40, max: 80 },
      } },
      operation: { inspect: true, wait: true } },
    handlers: {},
    observation: { query: async () => project({ feature, revision: 'fixture', items: [fact], truncated: false }) },
    operations: {
      inspect: async identity => identity.operationId === fact.operationId && identity.runId === fact.runId ? fact : null,
      subscribe: () => () => {},
    },
  };
}
