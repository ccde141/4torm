import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { CollaborationContext } from '../../../engine/collaboration/contracts.js';
import type { CollaborationReceipt } from '../../../engine/collaboration/receipts.js';
import { CollaborationRouter } from '../../../engine/collaboration/router.js';
import type { DelegationRecord } from '../../../engine/delegation/public.js';
import { agentRegistryFile, providersFile } from '../../../services/data-paths.js';
import { createFeatureDelegationRuntime } from '../../../services/feature-delegation.js';
import { stopActiveTradewindExecution } from '../../../services/tradewind-execution.js';
import { createTradewindDelegationTarget, createTradewindFeature } from '../public.js';
import { TRADEWIND_AGENT_CAPABILITY } from './agent-capability.js';

const identity = { role: 'monsoon' as const, agentId: 'season', sessionId: 'season-discussion' };
const setupContext: CollaborationContext = {
  actor: { type: 'system', id: 'fixture', actingAs: 'system' }, audience: 'internal',
  enabledFeatures: new Set(['tradewind']), permissions: new Set(['observe', 'design']), requestId: 'setup',
};
const graph = { orchestration: 'strict', nodes: [
  { id: 'entry', type: 'entry', label: '输入', initialEnvelope: '发布清单' },
  { id: 'gate', type: 'human-gate', label: '人工核对' }, { id: 'output', type: 'output', label: '交付' },
], edges: [{ source: 'entry', target: 'gate' }, { source: 'gate', target: 'output' }] };

test('Tradewind coordinator guidance matches topology, context, and human-gate contracts', () => {
  const target = createTradewindDelegationTarget('unused-fixture');
  assert.match(target.instructions, /strict.*DAG[\s\S]+handoff.*complete_task.*沿预设回边返工.*不支持 `meeting` 节点/);
  assert.match(target.instructions, /必调 `validate_workflow` 校验通过再启动/);
  assert.match(target.instructions, /mode="auto", profileId=/);
  assert.match(target.instructions, /checkpoint_delegation_context/);
  assert.match(target.instructions, /compact_workflow_node.*compact_workflow_meeting.*public.*chair/);
  assert.match(target.instructions, /allowAdminister[\s\S]+必须先调用 `read_workflow_node` 读完待审信封全部分页/);
  assert.match(target.instructions, /humanGate\.nextCursor.*envelopeCursor.*reviewRevision/);
  assert.match(target.instructions, /完全达标直接放行.*修订后的高质量 `content`.*核心材料缺失或实质不达标时保持等待/);
  assert.match(TRADEWIND_AGENT_CAPABILITY.guidance, /allowAdminister.*read_workflow_node.*reviewRevision.*submit_workflow_human_gate/);
  assert.doesNotMatch(TRADEWIND_AGENT_CAPABILITY.guidance, /人工关口仍由人类/);
});

type ModelRequest = { messages: { role: string; content: string }[]; tools: { function: { name: string } }[] };
type ModelReply = { name: string; args: Record<string, unknown> } | { content: string };

async function fixture(t: TestContext, model: (request: ModelRequest) => ModelReply) {
  const dir = await mkdtemp(path.join(os.tmpdir(), '4torm-tradewind-delegation-'));
  const feature = createTradewindFeature({ dataDir: dir });
  const router = new CollaborationRouter([feature.module]);
  const runtime = createFeatureDelegationRuntime(dir, router, [createTradewindDelegationTarget(dir)]);
  let providerFailure: unknown;
  let sequence = 0;
  const server = createServer(async (request, response) => {
    try {
      assert.equal(request.url, '/v1/chat/completions');
      const body: Buffer[] = [];
      for await (const chunk of request) body.push(Buffer.from(chunk));
      const reply = model(JSON.parse(Buffer.concat(body).toString()));
      const delta = 'name' in reply ? { tool_calls: [{ index: 0, id: `call_${++sequence}`, type: 'function',
        function: { name: reply.name, arguments: JSON.stringify(reply.args) } }] } : reply;
      const finish_reason = 'name' in reply ? 'tool_calls' : 'stop';
      response.setHeader('Content-Type', 'text/event-stream');
      response.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason }] })}\n\ndata: [DONE]\n\n`);
    } catch (error) {
      providerFailure = error;
      response.writeHead(400).end('fixture failure');
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    try {
      await runtime.dispose();
    } finally {
      await stopActiveTradewindExecution({ dataDir: dir });
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      await rm(dir, { recursive: true, force: true });
    }
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  for (const [file, content] of [
    [agentRegistryFile(dir), { season: { model: 'fixture:model' } }],
    [providersFile(dir), { providers: [{ id: 'fixture', baseUrl: `http://127.0.0.1:${address.port}/v1`, models: ['model'] }] }],
  ] as const) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(content));
  }
  await runtime.engine.initialize();
  await runtime.settings.bind('tradewind', 'fixture:model');
  const invoke = (method: string, input: unknown, context = setupContext) =>
    router.invoke({ feature: 'tradewind', method, input }, context);
  async function createWorkflow(name: string) {
    const result = await invoke('createWorkflow', { name, ...graph });
    const id = /wf-[a-z0-9-]+/.exec(String(result))?.[0];
    assert.ok(id, String(result));
    return id;
  }
  async function until(check: () => Promise<boolean>) {
    const until = Date.now() + 8_000;
    do {
      if (providerFailure) throw providerFailure;
      if (await check()) return;
      await delay(10);
    } while (Date.now() < until);
    throw new Error('Timed out waiting for the real delegation or workflow');
  }
  return { runtime, router, invoke, createWorkflow, until, recentRuns: feature.recentRuns };
}

test('Monsoon delegates a real scoped Tradewind execution and wakes on its verified delivery receipt', async t => {
  let workflowId = '';
  let sent = false;
  const { runtime, router, invoke, createWorkflow, until, recentRuns } = await fixture(t, request => {
    const names = request.tools.map(tool => tool.function.name);
    assert.ok(names.includes('start_workflow') && names.includes('stop_workflow'));
    assert.ok(!names.includes('create_workflow'));
    if (!sent) {
      sent = true;
      return { name: 'start_workflow', args: { workflowId, mode: 'manual' } };
    }
    const context = JSON.parse(request.messages.find(message => message.role === 'user')!.content) as {
      receipts: { id: string; fact: { status: string } }[];
    };
    const receipt = context.receipts.find(item => item.fact.status === 'completed');
    if (receipt) return { name: 'report_delegation', args: { kind: 'delivery', text: '人工核对后已交付。', receiptIds: [receipt.id] } };
    return { content: '等待当前执行的归档回执。' };
  });
  workflowId = await createWorkflow('发布核对');
  const listRuns = () => runtime.gateway.invokeTool('list_workflow_runs', { workflowId }, identity) as Promise<{
    items: { executionId: string; status: string }[];
  }>;
  const visible = (await runtime.gateway.tools(identity)).map(item => item.name);
  for (const tool of ['list_workflows', 'list_agents', 'list_workflow_runs', 'read_workflow',
    'read_workflow_run', 'read_workflow_node', 'read_workflow_meeting']) assert.ok(visible.includes(tool), tool);
  const directory = await runtime.gateway.invokeTool('list_workflows', {}, identity);
  assert.ok(JSON.stringify(directory).includes(workflowId));
  await assert.rejects(runtime.gateway.invokeTool('list_workflows', { workflowId }, identity), /仅可查询/);
  const definition = await runtime.gateway.invokeTool('read_workflow', { workflowId }, identity);
  assert.ok(JSON.stringify(definition).includes('发布核对'));
  await assert.rejects(runtime.gateway.invokeTool('read_workflow_meeting',
    { workflowId, executionId: 'fake-exec', nodeId: 'meeting', scope: 'chair' }, identity), /仅可查询/);
  for (const name of ['create_workflow', 'update_workflow', 'start_workflow', 'stop_workflow', 'submit_workflow_human_gate']) {
    assert.ok(!visible.includes(name), name);
    await assert.rejects(runtime.gateway.invokeTool(name, { workflowId }, identity), /仅可查询/);
  }
  const scope = { access: 'organize' as const, resourceId: workflowId };
  const ordinary = await runtime.gateway.delegationActions('tradewind', identity, scope);
  const authorized = await runtime.gateway.delegationActions('tradewind', identity, scope, { allowExecution: true });
  for (const tool of ['start_workflow', 'stop_workflow', 'message_workflow_node', 'pause_workflow_node_round',
    'end_workflow_meeting', 'join_workflow_meeting', 'leave_workflow_meeting', 'reorder_workflow_meeting',
    'speak_workflow_meeting', 'message_workflow_chair', 'abort_workflow_meeting_round',
    'compact_workflow_node', 'compact_workflow_meeting']) {
    assert.equal(ordinary.has(tool), false, tool);
    assert.equal(authorized.has(tool), true, tool);
  }

  let wakeCount = 0;
  const unsub = runtime.monsoon.subscribe(identity, event => { if (event.wake) wakeCount++; });
  t.after(unsub);
  const created = await runtime.gateway.invokeTool('start_delegation', {
    feature: 'tradewind', ...scope, allowExecution: true, objective: '运行发布核对，等待人工关口后交付。',
  }, identity) as DelegationRecord;
  let executionId = '';
  await until(async () => {
    const [run] = (await listRuns()).items;
    if (!run) return false;
    executionId = run.executionId;
    const status = await runtime.engine.inspect(identity, created.id);
    if (status.status === 'failed') assert.fail(status.reports.at(-1)?.text);
    const operation = await router.inspectOperation('tradewind', { operationId: workflowId, runId: executionId }, setupContext);
    return operation.status === 'waiting' && operation.phase === 'human-gate' && status.status === 'waiting';
  });
  assert.deepEqual(await runtime.monsoon.snapshot(identity), { outstanding: true, reports: [] });
  const wakeCountAtGate = wakeCount;
  await invoke('submitHumanGate', { executionId, nodeId: 'gate', content: '核对通过' }, {
    actor: { type: 'human', id: 'reviewer', actingAs: 'human' }, audience: 'human',
    enabledFeatures: new Set(['tradewind']), permissions: new Set(['administer']), requestId: 'review',
  });
  await until(async () => (await runtime.engine.inspect(identity, created.id)).status === 'delivery');
  const [report] = (await runtime.monsoon.snapshot(identity)).reports;
  assert.equal(report.kind, 'delivery');
  assert.equal(report.sender?.agentId, 'coordinator:tradewind');
  assert.ok(wakeCount > wakeCountAtGate);
  assert.equal(report.receiptIds.length, 1);
  const receipt = await runtime.gateway.invokeTool('read_delegation_receipt',
    { delegationId: created.id, receiptId: report.receiptIds[0] }, identity) as CollaborationReceipt;
  assert.equal(receipt.feature, 'tradewind');
  assert.equal(receipt.operationId, workflowId);
  assert.equal(receipt.runId, executionId);
  assert.equal(receipt.fact.status, 'completed');
  assert.deepEqual((await listRuns()).items.map(item => item.status), ['completed']);
  assert.match((await recentRuns(3)).items[0].outputSummary ?? '', /核对通过/);
  assert.equal((await recentRuns(3)).items[0].mode, 'manual');
  await assert.rejects(runtime.gateway.invokeTool('read_delegation_receipt', {
    delegationId: created.id, receiptId: receipt.id,
  }, { ...identity, sessionId: 'another-room' }));
  await runtime.monsoon.acknowledge(identity, created.id, report.revision);
  await runtime.gateway.invokeTool('accept_delegation', { delegationId: created.id }, identity);
  assert.deepEqual(await runtime.monsoon.snapshot(identity), { outstanding: false, reports: [] });
});

test('authorized gate review reads the current envelope before approval and tracks downstream completion', async t => {
  let workflowId = '';
  let executionId = '';
  let step = 0;
  let receiptId = '';
  let reviewRequested = false;
  const envelope = '请逐页核对：' + '上游交接内容。'.repeat(530);
  const replacement = '统筹已按验收条件核对并修订';
  const { runtime, invoke, until, recentRuns } = await fixture(t, request => {
    const names = request.tools.map(tool => tool.function.name);
    for (const tool of ['submit_workflow_human_gate', 'continue_workflow_run', 'reset_workflow_meeting',
      'delete_workflow_profile', 'delete_workflow', 'read_workflow_run_recovery']) assert.ok(names.includes(tool), tool);
    const last = request.messages.at(-1);
    if (step === 0) {
      step++;
      return { name: 'start_workflow', args: { workflowId } };
    }
    if (step === 1) {
      const accepted = JSON.parse(last!.content);
      assert.equal(accepted.status, 'accepted');
      executionId = accepted.executionId;
      step++;
      return { content: '等候当前关卡出现。' };
    }
    const target = { executionId, nodeId: 'gate' };
    if (step === 2) {
      if (!reviewRequested) return { content: '等候确认待审关卡。' };
      step++;
      return { name: 'submit_workflow_human_gate', args: target };
    }
    if (step === 3) {
      assert.match(last!.content, /reviewRevision/);
      step++;
      return { name: 'read_workflow_node', args: { workflowId, ...target } };
    }
    if (step === 4) {
      const waiting = JSON.parse(last!.content);
      assert.equal(waiting.status, 'waiting');
      assert.equal(waiting.humanGate.envelopeContent, envelope.slice(0, 2400));
      assert.ok(waiting.humanGate.nextCursor);
      assert.equal(waiting.humanGate.reviewRevision, undefined);
      step++;
      return { name: 'read_workflow_node', args: { workflowId, ...target, envelopeCursor: waiting.humanGate.nextCursor } };
    }
    if (step === 5) {
      const waiting = JSON.parse(last!.content);
      assert.equal(waiting.humanGate.envelopeContent, envelope.slice(2400));
      assert.ok(waiting.humanGate.reviewRevision);
      step++;
      return { name: 'submit_workflow_human_gate', args: { ...target, reviewRevision: waiting.humanGate.reviewRevision, content: replacement } };
    }
    if (step === 6) {
      if (last?.role === 'tool') assert.equal(JSON.parse(last.content).status, 'accepted');
      step++;
    }
    const context = JSON.parse(request.messages.find(message => message.role === 'user')!.content) as {
      receipts: { id: string; fact: { status: string } }[];
    };
    receiptId = context.receipts.find(item => item.fact.status === 'completed')?.id ?? '';
    return receiptId
      ? { name: 'report_delegation', args: { kind: 'delivery', text: replacement, receiptIds: [receiptId] } }
      : { content: '等候下游交付回执。' };
  });
  const result = await invoke('createWorkflow', { name: '分页代审', ...graph,
    nodes: graph.nodes.map(node => node.id === 'entry' ? { ...node, initialEnvelope: envelope } : node) });
  workflowId = /wf-[a-z0-9-]+/.exec(String(result))?.[0] ?? '';
  assert.ok(workflowId);
  const scope = { access: 'configure' as const, resourceId: workflowId };
  const executionOnly = await runtime.gateway.delegationActions('tradewind', identity, scope, { allowExecution: true });
  assert.ok(executionOnly.has('start_workflow'));
  assert.ok(!executionOnly.has('submit_workflow_human_gate'));
  assert.ok(!executionOnly.has('delete_workflow'));
  const delegation = await runtime.gateway.invokeTool('start_delegation', {
    feature: 'tradewind', ...scope, allowExecution: true, allowAdminister: true, objective: '审核上游交接内容',
  }, identity) as DelegationRecord;
  const gate = () => runtime.gateway.invokeTool('read_workflow_node', { workflowId, executionId, nodeId: 'gate' }, identity);
  await until(async () => {
    if (!executionId || (await runtime.engine.inspect(identity, delegation.id)).status !== 'waiting') return false;
    try { return (await gate() as { status: string }).status === 'waiting'; } catch { return false; }
  });
  reviewRequested = true;
  await runtime.gateway.invokeTool('instruct_delegation', { delegationId: delegation.id, text: '开始核对当前人类关卡' }, identity);
  await until(async () => (await runtime.engine.inspect(identity, delegation.id)).status === 'delivery');
  assert.equal(step, 7);
  assert.ok(receiptId);
  assert.equal((await recentRuns(1)).items[0].outputSummary, replacement);
});

test('an authorized workflow creation binds the saved workflow identity from its receipt', async t => {
  let turns = 0;
  const { runtime, invoke, until } = await fixture(t, request => {
    if (++turns === 1) {
      assert.ok(request.tools.some(tool => tool.function.name === 'create_workflow'));
      return { name: 'create_workflow', args: { name: '新流程 wf-decoy', ...graph } };
    }
    return { name: 'report_delegation', args: { kind: 'delivery', text: '新工作流已保存' } };
  });
  const created = await runtime.gateway.invokeTool('start_delegation', {
    feature: 'tradewind', access: 'organize', allowCreate: true, objective: '创建新流程',
  }, identity) as DelegationRecord;
  await until(async () => (await runtime.engine.inspect(identity, created.id)).status === 'delivery');
  const result = await runtime.engine.inspect(identity, created.id);
  assert.match(result.selectedResourceId ?? '', /^wf-[a-f0-9-]{36}$/);
  const saved = await invoke('readWorkflow', { workflowId: result.selectedResourceId }) as { text: string };
  assert.equal(JSON.parse(saved.text).name, '新流程 wf-decoy');
  assert.equal(result.resourceCreationPending, undefined);
});

test('Tradewind configure rejects cross-resource lookup and writes, and requires the current revision', async t => {
  let workflowId = '', otherId = '', otherRevision = '', revision = '', turn = 0;
  const toolResults: string[] = [];
  const { runtime, createWorkflow, invoke, until } = await fixture(t, request => {
    const tools = request.tools.map(tool => tool.function.name);
    assert.ok(tools.includes('read_workflow') && tools.includes('update_workflow'));
    assert.ok(!tools.includes('start_workflow') && !tools.includes('stop_workflow'));
    const last = request.messages.at(-1);
    if (last?.role === 'tool') toolResults.push(last.content);
    turn++;
    if (turn === 1) return { name: 'read_workflow', args: { workflowId } };
    if (turn === 2) {
      revision = (JSON.parse(last!.content) as { revision: string }).revision;
      assert.match(revision, /^[0-9a-f]{64}$/);
      return { name: 'update_workflow', args: { workflowId: otherId, expectedRevision: otherRevision, ...graph, name: '越界' } };
    }
    if (turn === 3) return { name: 'list_workflows', args: { workflowId: otherId } };
    if (turn === 4) return { name: 'update_workflow', args: { workflowId, expectedRevision: '0'.repeat(64), ...graph, name: '过期' } };
    if (turn === 5) return { name: 'update_workflow', args: { workflowId, expectedRevision: revision, ...graph, name: '核对已更新' } };
    return { name: 'report_delegation', args: { kind: 'delivery', text: '已按版本更新核对。' } };
  });
  workflowId = await createWorkflow('初稿');
  otherId = await createWorkflow('保留');
  const read = async (id: string) => await invoke('readWorkflow', { workflowId: id }) as { revision: string; text: string };
  otherRevision = (await read(otherId)).revision;
  const created = await runtime.gateway.invokeTool('start_delegation', {
    feature: 'tradewind', access: 'configure', resourceId: workflowId, objective: '按版本维护发布核对。',
  }, identity) as DelegationRecord;
  await until(async () => (await runtime.engine.inspect(identity, created.id)).status === 'delivery');
  assert.notEqual((await read(workflowId)).revision, revision);
  assert.equal(JSON.parse((await read(workflowId)).text).name, '核对已更新');
  assert.equal((await read(otherId)).revision, otherRevision);
  assert.equal(JSON.parse((await read(otherId)).text).name, '保留');
  assert.match(toolResults[1], /资源|未启用/);
  assert.match(toolResults[2], /未启用/);
  assert.match(toolResults[3], /已在其他位置更改/);
});

test('Tradewind rejects model-requested edits in inspect and execution in organize without the grant', async t => {
  let workflowId = '', revision = '';
  const { runtime, createWorkflow, invoke, until } = await fixture(t, request => {
    const scope = JSON.parse(request.messages.find(message => message.role === 'user')!.content) as { access: string };
    const names = request.tools.map(tool => tool.function.name);
    assert.ok(names.includes('read_workflow'));
    assert.ok(!names.includes('start_workflow') && !names.includes('stop_workflow'));
    if (scope.access === 'inspect') assert.ok(!names.includes('update_workflow'));
    if (request.messages.at(-1)?.role === 'tool') {
      const denied = scope.access === 'inspect' ? 'update_workflow' : 'start_workflow';
      assert.ok(request.messages.at(-1)!.content.includes('工具未在本轮授权：' + denied));
      return { name: 'report_delegation', args: { kind: 'delivery', text: '动作无授权。' } };
    }
    if (scope.access === 'inspect') return { name: 'update_workflow', args: { workflowId, expectedRevision: revision, ...graph, name: '越权' } };
    return { name: 'start_workflow', args: { workflowId, mode: 'manual' } };
  });
  workflowId = await createWorkflow('待授权');
  const read = () => invoke('readWorkflow', { workflowId }) as Promise<{ revision: string }>;
  revision = (await read()).revision;
  for (const access of ['inspect', 'organize']) {
    const created = await runtime.gateway.invokeTool('start_delegation', {
      feature: 'tradewind', access, resourceId: workflowId, objective: '检查授权边界。',
    }, identity) as DelegationRecord;
    await until(async () => (await runtime.engine.inspect(identity, created.id)).reports.some(item => item.text === '动作无授权。'));
  }
  assert.equal((await read()).revision, revision);
  const runs = await runtime.gateway.invokeTool('list_workflow_runs', { workflowId }, identity) as { items: unknown[] };
  assert.equal(runs.items.length, 0);
});
