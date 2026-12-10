import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { resolveToolTransportContract } from '../../model-runtime/config/tool-transport-contract.js';
import { runSubAgent } from './sub-agent-runner.js';
import { SUB_AGENT_MAX_ROUNDS, resolveSubAgentRounds } from './sub-agent-lifecycle.js';
import type { SubAgentEvent } from './sub-agent-types.js';

type Reply = string | { summary: unknown } | { error: number } | { tool: string; args: Record<string, unknown> };

test('气旋子任务拒绝无效预算，默认与最大预算保持 300 轮', () => {
  for (const rounds of [0, -1, 1.5, NaN, Infinity]) {
    assert.throws(() => resolveSubAgentRounds(rounds), /正整数/);
  }
  assert.equal(SUB_AGENT_MAX_ROUNDS, 300);
  assert.equal(resolveSubAgentRounds(), 300);
  assert.equal(resolveSubAgentRounds(1_000), 300);
  assert.equal(resolveSubAgentRounds(5), 5);
});

async function fixture(t: test.TestContext, native: boolean, replies: Reply[]) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cyclone-subagent-completion-'));
  const requests: Array<{ tools?: unknown[]; messages: Array<{ role: string; content: string }> }> = [];
  const abort = new AbortController();
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    requests.push(JSON.parse(body));
    const reply = replies[Math.min(requests.length - 1, replies.length - 1)];
    if (typeof reply === 'object' && 'error' in reply) {
      response.writeHead(reply.error, { 'content-type': 'application/json' })
        .end(JSON.stringify({ error: { message: 'fixture provider failure' } }));
      return;
    }
    const name = typeof reply === 'object' && 'tool' in reply ? reply.tool : 'done';
    const args = typeof reply === 'object' && 'tool' in reply ? reply.args : reply;
    const delta = typeof reply === 'string' ? { content: reply }
      : native ? { tool_calls: [{ index: 0, id: `done-${requests.length}`, type: 'function',
        function: { name, arguments: JSON.stringify(args) } }] }
        : { content: JSON.stringify({ type: 'tool_call', name, arguments: args }) };
    response.writeHead(200, { 'content-type': 'text/event-stream' }).end(
      `data: ${JSON.stringify({ choices: [{ delta, finish_reason: native && typeof reply !== 'string' ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`,
    );
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const address = server.address();
  assert(address && typeof address === 'object');
  const provider = { id: 'fixture', baseUrl: `http://127.0.0.1:${address.port}/v1`, models: ['model'] };
  await fs.writeFile(path.join(dataDir, 'providers.json'), JSON.stringify({ providers: [{ ...provider,
    toolTransports: { model: { status: native ? 'native-confirmed' : 'text-required', checkedAt: 'now',
      fingerprint: resolveToolTransportContract(provider, 'model').fingerprint } } }] }));
  await fs.mkdir(path.join(dataDir, 'agents'));
  await fs.writeFile(path.join(dataDir, 'agents', 'registry.json'), JSON.stringify({
    worker: { id: 'worker', model: 'fixture:model', config: { tools: ['read_file'], skills: [], toolMode: 'selected' } },
  }));
  const events: SubAgentEvent[] = [];
  return { requests, events, abort, params: {
    dataDir, workspaceDir: path.join(dataDir, 'workspace'), agentId: 'worker', task: '检查并汇报',
    context: '', systemPrompt: '', signal: abort.signal, maxRounds: 8,
    emit: (event: SubAgentEvent) => events.push(event),
  } };
}

for (const native of [true, false]) {
  const mode = native ? 'native' : 'text';
  test(`气旋 ${mode}: 补交保留已执行工具结果，不重跑工具`, async t => {
    const f = await fixture(t, native, [
      { tool: 'read_file', args: { filePath: 'evidence.txt' } }, '已核对证据', { summary: '证据已核对' },
    ]);
    await fs.mkdir(f.params.workspaceDir);
    await fs.writeFile(path.join(f.params.workspaceDir, 'evidence.txt'), 'EVIDENCE-42');
    const executors = path.join(f.params.dataDir, 'tools', 'executors');
    await fs.mkdir(executors, { recursive: true });
    for (const name of ['read_file.js', '_resolve.js']) {
      await fs.copyFile(new URL(`../../../../data/tools/executors/${name}`, import.meta.url), path.join(executors, name));
    }
    const result = await runSubAgent(f.params);
    assert.equal(result.status, 'success');
    assert.equal(f.requests.length, 3);
    assert.equal(f.events.filter(e => e.type === 'tool_call').length, 1);
    const results = f.events.filter(e => e.type === 'tool_result');
    assert.equal(results.length, 1);
    assert.equal(results[0].data.ok, true, results[0].data.result);
    assert.match(results[0].data.result, /EVIDENCE-42/);
    assert.ok(f.requests[2].messages.some(m => m.content?.includes('EVIDENCE-42')));
  });

  test(`气旋 ${mode}: 自然语言收尾后提醒 done，保留原结果并只成功一次`, async t => {
    const f = await fixture(t, native, ['已核对，结果 A。', { summary: '核对结果 A' }]);
    const result = await runSubAgent(f.params);
    assert.equal(result.status, 'success');
    assert.equal(result.summary, '核对结果 A');
    assert.equal(f.requests.length, 2);
    assert.equal(!!f.requests[0].tools?.length, native, '实际请求使用所选工具协议');
    const system = f.requests[0].messages.find(message => message.role === 'system')!.content;
    assert.equal(system.match(/## 4torm 身份边界与工区坐标/g)?.length, 1);
    assert.match(system, /隔离执行子任务/);
    assert.match(system, /不可以调用 delegate/);
    assert.doesNotMatch(system, /4torm 功能区认知/);
    assert.ok(f.requests[1].messages.some(m => m.role === 'assistant' && m.content === '已核对，结果 A。'));
    assert.match(f.requests[1].messages.at(-1)?.content ?? '', /done/);
    assert.deepEqual(f.events.filter(e => e.type === 'done' || e.type === 'error'), [{ type: 'done', data: result }]);
  });

  test(`气旋 ${mode}: 提醒后仍不调用 done，明确失败而不无限追加请求`, async t => {
    const f = await fixture(t, native, ['已经结束']);
    const result = await runSubAgent(f.params);
    assert.equal(result.status, 'error');
    assert.match(result.error ?? '', /done/);
    assert.equal(f.requests.length, 2);
  });

  test(`气旋 ${mode}: 补交不能突破原轮次预算`, async t => {
    const f = await fixture(t, native, ['已经结束', { summary: '不应收到' }]);
    const result = await runSubAgent({ ...f.params, maxRounds: 1 });
    assert.equal(result.status, 'timeout');
    assert.equal(f.requests.length, 1);
  });

  test(`气旋 ${mode}: provider 失败不触发补交重试`, async t => {
    const f = await fixture(t, native, [{ error: 402 }]);
    const result = await runSubAgent(f.params);
    assert.equal(result.status, 'error');
    assert.match(result.error ?? '', /402/);
    assert.equal(f.requests.length, 1);
  });

  test(`气旋 ${mode}: 取消后不能为了 done 继续推理`, async t => {
    const f = await fixture(t, native, ['已经结束', { summary: '不应成功' }]);
    const result = await runSubAgent({ ...f.params, emit: event => {
      f.params.emit(event);
      if (event.type === 'token') f.abort.abort();
    } });
    assert.equal(result.status, 'aborted');
    assert.equal(f.requests.length, 1);
  });

  test(`气旋 ${mode}: 空 done 不能算作成功`, async t => {
    const f = await fixture(t, native, [{ summary: '   ' }]);
    const result = await runSubAgent(f.params);
    assert.equal(result.status, 'error');
    assert.match(result.error ?? '', /summary/);
    assert.equal(f.requests.length, 1);
  });
}
