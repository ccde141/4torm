import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { HandoffQueue } from '../foundation/handoff-queue.js';
import type { HandoffSelection } from '../foundation/handoff-target.js';
import { BUILTIN_EVENT_IDS, type Envelope, type ExecutionContext } from '../foundation/types/index.js';
import { AgentExecutor, activeNodeRunners } from '../nodes/agent.js';
import type { NodeRunner, NodeRunnerEvent, QueuedMessage } from './node-runner.js';
import { resolveToolTransportContract } from '../../../model-runtime/config/tool-transport-contract.js';
import { agentRolePromptFile } from '../../../services/data-paths.js';
import { listMemory, writeMemory } from '../../shared/agent-memory.js';

interface ModelRequest {
  messages: Array<{ role: string; content?: string }>;
  tools?: Array<{ function: { name: string; parameters?: { properties?: Record<string, { type?: string }> } } }>;
}

const envelopeTools = ['envelope_add', 'envelope_list', 'envelope_remove', 'complete_task'];
const sourceLabel = '上游·需求登记岗';
const inputText = '请核对这份测试发票。';
const reviewerRole = '用审阅员的口吻讲清证据。';

async function startNode(t: test.TestContext, orchestration: 'handoff' | 'strict' = 'handoff',
  prepareData?: (dataDir: string) => Promise<void>) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-agent-round-'));
  const dataDir = path.join(root, 'fixture-data');
  const agentDir = path.join(dataDir, 'agents');
  const signal = new AbortController();
  const queue = new HandoffQueue();
  const execution: { task?: Promise<void> } = {};
  t.after(async () => {
    signal.abort();
    queue.abort();
    try { await execution.task; }
    finally { await fs.rm(root, { recursive: true, force: true }); }
  });
  await fs.mkdir(agentDir, { recursive: true });
  await fs.writeFile(path.join(agentDir, 'registry.json'), JSON.stringify({
    reviewer: { name: '工作资料审阅员', model: 'fixture:demo', config: {
      tools: [], toolMode: 'selected', promptProfile: 'creative',
    } },
  }));
  const rolePath = agentRolePromptFile(dataDir, 'reviewer');
  await fs.mkdir(path.dirname(rolePath), { recursive: true });
  await fs.writeFile(rolePath, reviewerRole);
  const provider = {
    id: 'fixture', baseUrl: 'https://round-context.invalid/v1', models: ['demo'],
    providerType: 'openai-compatible' as const, transport: 'openai-chat-completions' as const,
  };
  await fs.writeFile(path.join(dataDir, 'providers.json'), JSON.stringify({ providers: [{ ...provider,
    ...(orchestration === 'strict' ? { toolTransports: { demo: { status: 'text-required', checkedAt: 'fixture',
      fingerprint: resolveToolTransportContract(provider, 'demo').fingerprint } } } : {}),
  }] }));
  await prepareData?.(dataDir);
  const ready = Promise.withResolvers<void>();
  const completed = Promise.withResolvers<void>();
  const deliveries: Array<{ content: string; selection?: HandoffSelection }> = [];
  const context: ExecutionContext = {
    nodeId: 'reviewer', workflowId: 'round-context', executionId: path.basename(root),
    nodeConfig: { agentId: 'reviewer', _nodeLabel: '检查岗', role: '核对工作资料再交接' },
    dataDir, runDir: path.join(root, 'run'), signal: signal.signal, mode: 'manual', orchestration,
    ...(orchestration === 'handoff' ? { handoffRoutes: [{ edgeId: 'to-exit', targetNodeId: 'exit', label: '归档出口' }] } : {}),
    nodeAgentMap: { reviewer: 'reviewer' },
    nodeLabelMap: { reviewer: '检查岗', intake: sourceLabel, peer: '协作者', exit: '归档出口' },
    nodeRoleMap: { reviewer: '核对资料' },
    waitForInputs() { ready.resolve(); return queue.take().then(envelope => [envelope]); },
    async sendHandoff(content, _event, _port, _header, selection) { deliveries.push({ content, selection }); },
    emit(event) { if (event === BUILTIN_EVENT_IDS.WORK_DONE) completed.resolve(); },
    setState() {},
    pushToken() {},
  };
  const task = new AgentExecutor().execute(context);
  execution.task = task;
  await Promise.race([ready.promise, task.then(() => { throw new Error('节点未进入等待信封状态'); })]);
  const runner = activeNodeRunners.get(context.nodeId, context.executionId);
  assert.ok(runner);
  const envelope: Envelope = {
    envelopeId: 'fixture-envelope', activationId: 'fixture-activation', handoffId: 'fixture-delivery',
    source: 'intake', executionId: context.executionId, portIndex: 2,
    content: inputText, contentType: 'text/plain', eventTypeId: BUILTIN_EVENT_IDS.HANDOFF,
    timestamp: '2026-11-26T08:00:00.000Z',
  };
  return { runner, queue, envelope, deliveries, completed: completed.promise };
}

function modelReply(delta: object, finishReason = 'stop'): Response {
  const body = JSON.stringify({ choices: [{ delta, finish_reason: finishReason }] });
  return new Response(`data: ${body}\n\ndata: [DONE]\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
}

function sealReply(): Response {
  return modelReply({ tool_calls: [{ index: 0, id: 'seal-fixture', type: 'function', function: {
    name: 'complete_task', arguments: JSON.stringify({ targetNodeId: 'exit', note: '核对完毕' }),
  } }] }, 'tool_calls');
}

function nextEvent<T extends NodeRunnerEvent['type']>(runner: NodeRunner, type: T) {
  const seen = runner.getSnapshot().lastSeq;
  return new Promise<Extract<NodeRunnerEvent, { type: T }>>(resolve => {
    const listener = (event: NodeRunnerEvent) => {
      if (event.type !== type || (event.seq ?? 0) <= seen) return;
      runner.removeEventListener(listener);
      resolve(event as Extract<NodeRunnerEvent, { type: T }>);
    };
    runner.addEventListener(listener);
  });
}

async function exchange(runner: NodeRunner, message: QueuedMessage) {
  const done = nextEvent(runner, 'done');
  runner.push(message);
  assert.equal((await done).outcome, 'completed');
  while (runner.isBusy()) await new Promise<void>(resolve => setImmediate(resolve));
}

function offeredEnvelopeTools(request: ModelRequest) {
  return request.tools?.map(tool => tool.function.name).filter(name => envelopeTools.includes(name)) ?? [];
}

function requestText(request: ModelRequest): string {
  return request.messages.map(message => message.content ?? '').join('\n');
}

for (const protocol of ['native', 'text'] as const) {
  test(`节点 ${protocol} 记忆工具可查阅且拒绝写入`, { timeout: 5_000 }, async t => {
    const { runner } = await startNode(t, protocol === 'native' ? 'handoff' : 'strict');
    const dataDir = runner.getDataDir();
    const { slug } = await writeMemory(dataDir, 'reviewer', {
      summary: '核对规则', detail: '核对时保留原始编号。', category: 'fact', source: 'fixture', now: new Date().toISOString(),
    });
    const call = (name: string, args: Record<string, unknown>) => protocol === 'text'
      ? modelReply({ content: JSON.stringify({ type: 'tool_call', name, arguments: args }) })
      : modelReply({ tool_calls: [{ index: 0, id: name, type: 'function', function: {
        name, arguments: JSON.stringify(args),
      } }] }, 'tool_calls');
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
      const body = String(init.body);
      switch (++calls) {
        case 1: {
          const request: ModelRequest = JSON.parse(body);
          const prompt = request.messages[0].content ?? '';
          assert.ok(prompt.startsWith(reviewerRole));
          assert.match(prompt, /核对工作资料再交接[\s\S]+高审美产出岗：用角色自身的审美视角与鲜活语感/);
          assert.match(prompt, /4torm 的「信风 · 工作流固定节点」场景/);
          assert.doesNotMatch(prompt, /框架导航|基础协作准则|平等的协作者/);
          assert.equal(prompt.includes('## 可用工具'), protocol === 'text');
          assert.match(body, /recall_search/);
          assert.match(body, /recall_read/);
          assert.doesNotMatch(body, /memory_manage|memory_write/);
          return call('memory_manage', { action: 'create', summary: '不应入库', detail: '测试拒绝写入' });
        }
        case 2:
          assert.match(body, /工具未在本轮授权|tool is not authorized for this turn/);
          return call('recall_read', { id: `memory:${slug}` });
        case 3:
          assert.match(body, /核对时保留原始编号/);
          return modelReply({ content: '查阅完成。' });
        default: throw new Error('意外的模型请求');
      }
    });
    await exchange(runner, { source: 'human', content: '查阅之前的核对规则。' });
    assert.equal(calls, 3);
    assert.deepEqual((await listMemory(dataDir, 'reviewer')).map(entry => entry.slug), [slug]);
  });

  test(`节点 ${protocol} 按需用当前对话和下一封信封分别查询记忆`, { timeout: 5_000 }, async t => {
    const { runner, queue, envelope, completed } = await startNode(t, protocol === 'native' ? 'handoff' : 'strict', async dataDir => {
      for (const keyword of ['amberharbor', 'violetquartz']) {
        await writeMemory(dataDir, 'reviewer', { summary: `${keyword} fixture memory`, detail: `${keyword} fixture body`,
          category: 'feedback', source: 'fixture', now: new Date().toISOString() });
      }
    });
    const search = () => protocol === 'native' ? modelReply({ tool_calls: [{ index: 0, id: 'search-fixture', type: 'function',
      function: { name: 'recall_search', arguments: JSON.stringify({ useCurrentInput: true, kind: 'memory' }) } }] }, 'tool_calls')
      : modelReply({ content: JSON.stringify({ type: 'tool_call', name: 'recall_search',
        arguments: { useCurrentInput: 'true', kind: 'memory' } }) });
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
      const request: ModelRequest = JSON.parse(String(init.body));
      const prompt = request.messages[0].content ?? '';
      assert.doesNotMatch(prompt, /fixture memory|fixture body/);
      if (protocol === 'native') assert.equal(request.tools?.find(tool => tool.function.name === 'recall_search')
        ?.function.parameters?.properties?.useCurrentInput?.type, 'boolean');
      else assert.match(prompt, /useCurrentInput/);
      switch (++calls) {
        case 1: return search();
        case 2: {
          const current = request.messages.at(-1)?.content ?? '';
          assert.match(current, /amberharbor fixture memory/);
          assert.doesNotMatch(current, /violetquartz/);
          return modelReply({ content: '已查阅会话相关记忆。' });
        }
        case 3: return search();
        case 4: {
          const current = request.messages.at(-1)?.content ?? '';
          assert.match(current, /violetquartz fixture memory/);
          assert.doesNotMatch(current, /amberharbor/);
          return protocol === 'native' ? sealReply()
            : modelReply({ content: JSON.stringify({ type: 'tool_call', name: 'complete_task', arguments: { note: '已核对' } }) });
        }
        default: throw new Error('意外的模型请求');
      }
    });
    await exchange(runner, { source: 'human', content: 'amberharbor' });
    const done = nextEvent(runner, 'done');
    queue.push({ ...envelope, content: 'violetquartz' });
    assert.equal((await done).outcome, 'completed');
    await completed;
    assert.equal(calls, 4);
  });
}

test('实际节点运行按等待信封、正式交付和交付后发话配置模型请求', { timeout: 5_000 }, async t => {
  const { runner, queue, envelope, deliveries, completed } = await startNode(t);
  const requests: ModelRequest[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)));
    switch (requests.length) {
      case 1: return modelReply({ content: '收到，等候正式交接。' });
      case 2: return modelReply({ content: '我已经检查完毕。' });
      case 3:
        assert.equal(deliveries.length, 0, '普通答复不能触发正式交接');
        return sealReply();
      case 4: return modelReply({ content: '交接已完成。' });
      default: throw new Error('意外的模型请求');
    }
  });
  await exchange(runner, { source: 'human', content: '你在等什么？' });
  assert.equal(deliveries.length, 0);
  const formalDone = nextEvent(runner, 'done');
  queue.push(envelope);
  assert.equal((await formalDone).outcome, 'completed');
  await completed;
  while (runner.isBusy()) await new Promise<void>(resolve => setImmediate(resolve));
  await exchange(runner, { source: 'human', content: '上一份资料现在是什么状态？' });

  assert.equal(requests.length, 4);
  const [before, formal, reminder, after] = requests;
  assert.ok(before.messages[0]?.content?.includes(path.join(runner.getDataDir(), 'tradewind', 'workflows', 'round-context', 'workspace')));
  assert.deepEqual(offeredEnvelopeTools(before), []);
  assert.ok(before.messages[0]?.content?.includes('本轮由人类对话触发'));
  assert.ok(before.messages[0]?.content?.includes('等待首封正式信封'), '模型能看到第一封还未到达');
  assert.equal(before.messages.at(-1)?.content, '你在等什么？');
  assert.deepEqual(offeredEnvelopeTools(formal).sort(), [...envelopeTools].sort());
  assert.ok(formal.messages.at(-1)?.content?.includes(`上游：${sourceLabel}；入口端口：${envelope.portIndex}`));
  assert.ok(formal.messages.at(-1)?.content?.includes(inputText));
  const completionPrompt = reminder.messages.at(-1)?.content ?? '';
  assert.match(completionPrompt, /本轮是信封轮/);
  assert.match(completionPrompt, /complete_task/);
  assert.deepEqual(deliveries, [{ content: '## 交接备注\n核对完毕', selection: { edgeId: 'to-exit', targetNodeId: 'exit' } }]);
  assert.deepEqual(offeredEnvelopeTools(after), []);
  assert.ok(after.messages[0]?.content?.includes('已交接上一封信封'), '模型能看到已经发生的交接');
  assert.equal(after.messages.at(-1)?.content, '上一份资料现在是什么状态？');
});

test('严格依赖文本模型只在正式信封轮获得显式封口工具', { timeout: 5_000 }, async t => {
  const { runner, queue, envelope, deliveries, completed } = await startNode(t, 'strict');
  const requests: ModelRequest[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)));
    switch (requests.length) {
      case 1: return modelReply({ content: '收到补充。' });
      case 2: return modelReply({ content: '已经核对资料。' });
      case 3:
        assert.equal(deliveries.length, 0);
        return modelReply({ content: JSON.stringify({ type: 'tool_call', name: 'complete_task', arguments: { note: '已核对' } }) });
      default: throw new Error('意外的模型请求');
    }
  });
  await exchange(runner, { source: 'human', actor: { type: 'agent' }, content: '资料以扫描件为准。' });
  const finished = nextEvent(runner, 'done');
  queue.push(envelope);
  assert.equal((await finished).outcome, 'completed');
  await completed;

  assert.equal(requests.length, 3);
  assert.match(requests[0].messages[0]?.content ?? '', /本轮由其他 Agent/);
  assert.doesNotMatch(requests[0].messages[0]?.content ?? '', /envelope_add|complete_task/);
  assert.equal(requests[1].tools, undefined);
  assert.match(requests[1].messages[0]?.content ?? '', /当前岗位任务[\s\S]*核对工作资料再交接[\s\S]*### complete_task/);
  assert.match(requests[2].messages.at(-1)?.content ?? '', /本轮是信封轮/);
  assert.deepEqual(deliveries, [{ content: '## 交接备注\n已核对', selection: undefined }]);
});

test('暂停期间处理同伴联络后，恢复请求重新指向原信封', { timeout: 5_000 }, async t => {
  const { runner, queue, envelope, deliveries, completed } = await startNode(t);
  const firstRequest = Promise.withResolvers<void>();
  const requests: ModelRequest[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)));
    switch (requests.length) {
      case 1: return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('fixture paused', 'AbortError')), { once: true });
        firstRequest.resolve();
      });
      case 2: return modelReply({ content: '已回答协作者的临时问题。' });
      case 3: return sealReply();
      default: throw new Error('意外的模型请求');
    }
  });
  queue.push(envelope);
  await firstRequest.promise;
  const paused = nextEvent(runner, 'paused');
  const original = runner.getRoundIdentity();
  assert.ok(original);
  assert.equal(runner.pause(original.runId), true);
  await paused;
  assert.deepEqual(deliveries, []);

  await exchange(runner, { source: 'contact', contactFrom: 'peer', content: '临时的协作问题。' });
  const contact = requests[1];
  assert.deepEqual(offeredEnvelopeTools(contact), []);
  assert.ok(contact.messages[0]?.content?.includes('本轮由协作者联络触发'));
  assert.ok(contact.messages[0]?.content?.includes('暂停处理的正式信封'));
  const resumed = nextEvent(runner, 'done');
  assert.equal(runner.resume(original.runId), true);
  assert.equal((await resumed).outcome, 'completed');
  await completed;
  assert.equal(requests.length, 3);
  assert.equal(deliveries.length, 1);

  const request = requests[2];
  assert.ok(requestText(request).includes('已回答协作者的临时问题。'));
  assert.deepEqual(offeredEnvelopeTools(request).sort(), [...envelopeTools].sort());
  const current = request.messages.at(-1);
  assert.equal(current?.role, 'user');
  assert.match(current?.content ?? '', /恢复/);
  assert.ok(current?.content?.includes(inputText));
  assert.equal(runner.getSnapshot().messages.filter(message =>
    message.role === 'user' && message.content.includes(inputText)).length, 1);
});
