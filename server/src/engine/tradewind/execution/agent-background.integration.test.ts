import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Fastify from 'fastify';
import { resolveToolTransportContract } from '../../../model-runtime/config/tool-transport-contract.js';
import { toolRoutes } from '../../../routes/tools.js';
import { backgroundExecutions } from '../../../services/background-execution.js';
import type { ExecutionContext } from '../foundation/types/index.js';
import { AgentExecutor, activeNodeRunners } from '../nodes/agent.js';
import type { NodeRunner, NodeRunnerEvent } from './node-runner.js';

interface ModelRequest {
  messages: Array<{ role: string; content?: string }>;
  tools?: Array<{ function: { name: string } }>;
}

async function fixture(t: test.TestContext, native: boolean) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-node-background-'));
  const dataDir = path.join(root, 'isolated-data');
  const controller = new AbortController();
  const stopped = Promise.withResolvers<[]>();
  const completedTask = Promise.withResolvers<string>();
  const cancelledTask = Promise.withResolvers<string>();
  const app = Fastify();
  const tasks: Promise<void>[] = [];
  const env = { TOOL_BRIDGE_URL: process.env.TOOL_BRIDGE_URL, FOURTORM_INTERNAL_CERT_FILE: process.env.FOURTORM_INTERNAL_CERT_FILE };
  t.after(async () => {
    completedTask.resolve('ordinary fixture cleanup');
    cancelledTask.resolve('ordinary fixture cleanup');
    controller.abort();
    stopped.resolve([]);
    try { await Promise.all(tasks); }
    finally {
      await app.close();
      for (const [key, value] of Object.entries(env)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await fs.rm(root, { recursive: true, force: true });
    }
  });
  await fs.mkdir(path.join(dataDir, 'agents'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'agents', 'registry.json'), JSON.stringify({ fixture: {
    name: 'Fixture', model: 'isolated:model', config: { tools: ['run_command'], toolMode: 'selected' },
  } }));
  const provider = { id: 'isolated', baseUrl: 'https://node-background.invalid/v1', models: ['model'] };
  await fs.writeFile(path.join(dataDir, 'providers.json'), JSON.stringify({ providers: [{ ...provider,
    toolTransports: { model: { status: native ? 'native-confirmed' : 'text-required', checkedAt: 'fixture',
      fingerprint: resolveToolTransportContract(provider, 'model').fingerprint } },
  }] }));

  const commands: string[] = [];
  app.decorate('dataDir', dataDir);
  app.decorate('projectRoot', root);
  await app.register(toolRoutes, {
    prefix: '/api/tools', backgroundGraceMs: 0,
    executeTool: async (_dataDir, tool, args, _agentId, _workspace, _sandbox, _meta, signal) => {
      assert.equal(tool, 'run_command');
      assert.ok(args.command === 'fixture-complete' || args.command === 'fixture-cancel');
      commands.push(args.command);
      const task = args.command === 'fixture-complete' ? completedTask : cancelledTask;
      const aborted = () => task.reject(new DOMException('fixture cancelled', 'AbortError'));
      signal?.addEventListener('abort', aborted, { once: true });
      try { return await task.promise; }
      finally { signal?.removeEventListener('abort', aborted); }
    },
  });
  const certFile = path.join(root, 'loopback-fixture.pem');
  await fs.writeFile(certFile, 'The loopback HTTP fixture does not use a TLS certificate.\n');
  process.env.FOURTORM_INTERNAL_CERT_FILE = certFile;
  process.env.TOOL_BRIDGE_URL = await app.listen({ host: '127.0.0.1', port: 0 });

  const workflowId = 'fixture-workflow';
  const executionId = path.basename(root);
  async function start(nodeId: string) {
    const ready = Promise.withResolvers<void>();
    const context: ExecutionContext = {
      executionId, workflowId, nodeId, dataDir, runDir: path.join(root, 'run'), signal: controller.signal, mode: 'manual',
      nodeConfig: { agentId: 'fixture', _nodeLabel: nodeId },
      nodeAgentMap: { [nodeId]: 'fixture' }, nodeLabelMap: { [nodeId]: nodeId }, nodeRoleMap: { [nodeId]: 'fixture' },
      waitForInputs() { ready.resolve(); return stopped.promise; },
      async sendHandoff() { assert.fail('普通发话没有信封交接权'); },
      emit() {}, setState() {}, pushToken() {},
    };
    const task = new AgentExecutor().execute(context);
    tasks.push(task);
    await Promise.race([ready.promise, task.then(() => assert.fail('节点意外退出'))]);
    const runner = activeNodeRunners.get(nodeId, executionId);
    assert.ok(runner);
    return runner;
  }
  const owner = await start('owner');
  const sibling = await start('sibling');
  return { owner, sibling, commands, completedTask, ownerId: `tradewind:${workflowId}:${executionId}:owner` };
}

function reply(delta: object, finishReason = 'stop') {
  return new Response(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: finishReason }] })}\n\ndata: [DONE]\n\n`,
    { headers: { 'Content-Type': 'text/event-stream' } });
}

async function exchange(runner: NodeRunner, content: string) {
  const seen = runner.getSnapshot().lastSeq;
  const done = new Promise<NodeRunnerEvent>(resolve => {
    const listener = (event: NodeRunnerEvent) => {
      if ((event.type === 'done' || event.type === 'error') && (event.seq ?? 0) > seen) {
        runner.removeEventListener(listener);
        resolve(event);
      }
    };
    runner.addEventListener(listener);
  });
  runner.push({ source: 'human', content });
  const event = await done;
  if (event.type === 'error') assert.fail(event.message);
  assert.ok(event.type === 'done' && event.outcome === 'completed');
  while (runner.isBusy()) await new Promise<void>(resolve => setImmediate(resolve));
}

function lastResult(request: ModelRequest) { return request.messages.at(-1)?.content ?? ''; }

function executionHandle(request: ModelRequest) {
  const match = lastResult(request).match(/executionId:\s*([\da-f-]+)/i);
  assert.ok(match, '后台命令向模型返回了工作句柄');
  return match[1];
}

for (const native of [true, false]) {
  test(`信风 ${native ? 'native' : 'text'} 节点管理属于自己的后台执行`, { timeout: 8_000 }, async t => {
    const { owner, sibling, commands, completedTask, ownerId } = await fixture(t, native);
    const waitEntered = Promise.withResolvers<void>();
    const wait = backgroundExecutions.wait.bind(backgroundExecutions);
    let waitId = '';
    let cancelId = '';
    let calls = 0;
    t.mock.method(backgroundExecutions, 'wait', (...args: Parameters<typeof wait>) => {
      assert.equal(args[0], waitId);
      assert.equal(args[1], 'conversation');
      assert.equal(args[2], ownerId);
      assert.equal(args[3], 2_750);
      assert.ok(args[4] instanceof AbortSignal);
      waitEntered.resolve();
      return wait(...args);
    });
    const call = (name: string, args: object) => native
      ? reply({ tool_calls: [{ index: 0, id: `call-${calls}`, type: 'function',
        function: { name, arguments: JSON.stringify(args) } }] }, 'tool_calls')
      : reply({ content: JSON.stringify({ type: 'tool_call', name, arguments: args }) });
    t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
      const request: ModelRequest = JSON.parse(String(init.body));
      switch (++calls) {
        case 1:
          assert.equal(Boolean(request.tools), native);
          for (const name of ['run_command', 'inspect_execution', 'wait_execution', 'terminate_execution']) {
            if (native) assert.ok(request.tools?.some(tool => tool.function.name === name));
            else assert.ok(request.messages[0]?.content?.includes(name));
          }
          return call('run_command', { command: 'fixture-complete' });
        case 2:
          waitId = executionHandle(request);
          return call('run_command', { command: 'fixture-cancel' });
        case 3:
          cancelId = executionHandle(request);
          return reply({ content: '两个后台执行已登记。' });
        case 4: return call('inspect_execution', { executionId: waitId });
        case 5:
          assert.match(lastResult(request), /不属于|未找到/);
          return call('terminate_execution', { executionId: cancelId });
        case 6:
          assert.match(lastResult(request), /不属于|未找到/);
          return reply({ content: '同一工作流的其他节点没有这些权限。' });
        case 7: return call('wait_execution', { executionId: waitId, timeoutMs: '2750' });
        case 8:
          assert.match(lastResult(request), /completed/);
          assert.match(lastResult(request), /fixture result/);
          return call('terminate_execution', { executionId: cancelId });
        case 9:
          assert.match(lastResult(request), /cancelling|cancelled/);
          return reply({ content: '已取得一个结果并取消另一个执行。' });
        default: throw new Error('意外的模型请求');
      }
    });

    await exchange(owner, '启动两个隔离任务。');
    assert.equal(backgroundExecutions.inspect(waitId, 'conversation', ownerId)?.status, 'running');
    await exchange(sibling, '尝试读取和终止另一个节点的任务。');
    assert.equal(backgroundExecutions.inspect(cancelId, 'conversation', ownerId)?.status, 'running');

    const finishing = exchange(owner, '等待第一个任务并取消第二个任务。');
    await Promise.race([waitEntered.promise, finishing.then(() => assert.fail('空等前竟然结束了发话'))]);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(calls, 7, '工具等待期间不会重复调用模型');
    assert.equal(owner.isBusy(), true);
    completedTask.resolve('fixture result');
    await finishing;
    assert.equal(calls, 9);
    assert.deepEqual(commands, ['fixture-complete', 'fixture-cancel']);
    const result = await backgroundExecutions.waitUntilSettled(cancelId, 'conversation', ownerId);
    assert.equal(result.status, 'cancelled');
  });
}
