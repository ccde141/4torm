import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { resolveToolTransportContract } from '../../../model-runtime/config/tool-transport-contract.js';
import { execDelegate } from './node-runner-tools.js';

for (const native of [true, false]) {
  test(`信风委托使用工作流公共目录（${native ? '原生' : '文本'}工具）`, async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-delegate-workspace-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const dataDir = path.join(root, 'fixture-data');
    const workspace = path.join(dataDir, 'tradewind', 'workflows', 'workflow-a', 'workspace');
    const personal = path.join(root, 'agent-personal');
    const executors = path.join(dataDir, 'tools', 'executors');
    await Promise.all([workspace, personal, executors, path.join(dataDir, 'agents')]
      .map(dir => fs.mkdir(dir, { recursive: true })));

    const provider = { id: 'fixture', baseUrl: 'https://delegate-workspace.invalid/v1', models: ['model'] };
    await Promise.all([
      fs.writeFile(path.join(dataDir, 'agents', 'registry.json'), JSON.stringify({
        agent: { name: 'Agent', model: 'fixture:model', config: { workspace: personal,
          tools: ['read_file'], toolMode: 'selected' } },
      })),
      fs.writeFile(path.join(dataDir, 'providers.json'), JSON.stringify({ providers: [{ ...provider,
        toolTransports: { model: { status: native ? 'native-confirmed' : 'text-required', checkedAt: 'fixture',
          fingerprint: resolveToolTransportContract(provider, 'model').fingerprint } } }] })),
      fs.writeFile(path.join(workspace, 'evidence.txt'), 'workflow version'),
      fs.writeFile(path.join(personal, 'evidence.txt'), 'personal version'),
      ...['read_file.js', '_resolve.js'].map(name => fs.copyFile(
        new URL(`../../../../../data/tools/executors/${name}`, import.meta.url), path.join(executors, name))),
    ]);

    let requests = 0;
    t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      requests++;
      assert.equal(!!body.tools?.length, native);
      assert.ok(body.messages[0].content.includes(workspace), 'the delegate prompt must name the workflow workspace');
      assert.ok(!body.messages[0].content.includes(personal));
      assert.ok(requests <= 2, 'the delegate should finish after reading once');
      const name = requests === 1 ? 'read_file' : 'done';
      const args = requests === 1 ? { filePath: 'evidence.txt' } : { summary: 'read the workflow version' };
      if (requests === 2) {
        assert.match(JSON.stringify(body.messages), /workflow version/);
        assert.doesNotMatch(JSON.stringify(body.messages), /personal version/);
      }
      const delta = native ? { tool_calls: [{ index: 0, id: `tool-${requests}`, type: 'function',
        function: { name, arguments: JSON.stringify(args) } }] }
        : { content: JSON.stringify({ type: 'tool_call', name, arguments: args }) };
      const event = JSON.stringify({ choices: [{ delta, finish_reason: native ? 'tool_calls' : 'stop' }] });
      return new Response(`data: ${event}\n\ndata: [DONE]\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
    });

    const outcome = await execDelegate({ dataDir, workspace, workflowId: 'workflow-a', executionId: 'execution-a',
      nodeId: 'node-a', agentId: 'agent', model: 'fixture:model', temperature: 0, toolNames: ['read_file'],
      skillIds: [], sandboxLevel: 'project', systemPrompt: '', signal: new AbortController().signal },
    { task: 'Read evidence.txt', context: '', systemPrompt: 'Verify the evidence.' }, () => {});
    assert.equal(outcome.ok, true, outcome.result);
    assert.match(outcome.result, /read the workflow version/);
    assert.equal(requests, 2);
  });
}
