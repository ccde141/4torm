import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { browserRuntime, type BrowserRuntimeInput } from '../../services/browser-runtime.js';
import { SessionRunner, type SessionRunnerOpts } from '../conversation/session-runner.js';
import { memberExecutor } from '../conversation/team/executor.js';
import { loadAgent } from './agent-loader.js';
import { loadAgentToolDefs } from './tool-defs-loader.js';
import { runNativeSubAgent } from './native-sub-agent-runner.js';
import { runTextSubAgent } from './text-sub-agent-executor.js';
import { execToolUnifiedOutcome } from './exec-tool.js';
import { recentToolImage } from './tool-media-access.js';
import { readToolImageBytes } from './tool-media-store.js';

async function fixture(t: test.TestContext, browserArgs: Record<string, string> = { action: 'inspect' }) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'browser-entrypoints-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  await fs.mkdir(path.join(dataDir, 'agents'), { recursive: true });
  await fs.mkdir(path.join(dataDir, 'skills'), { recursive: true });
  await fs.cp(new URL('../../../../data/skills/browser/', import.meta.url), path.join(dataDir, 'skills/browser'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'agents/registry.json'), JSON.stringify({ a: { id: 'a', name: 'A',
    model: 'p:model', config: { skills: ['browser'], tools: [], toolMode: 'selected' } } }));
  await fs.writeFile(path.join(dataDir, 'providers.json'), JSON.stringify({ providers: [{
    id: 'p', baseUrl: 'https://isolated.invalid/v1', models: ['model', 'text-only'],
    modelCapabilities: { 'text-only': { vision: { status: 'unsupported', method: 'image-input-v1' } } },
  }] }));
  const executions: BrowserRuntimeInput[] = [];
  const requestBodies: string[] = [];
  t.mock.method(browserRuntime, 'execute', async (input: BrowserRuntimeInput) => { executions.push(input); return 'fixture-browser-result'; });
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const rawBody = String(init?.body);
    requestBodies.push(rawBody);
    const body = JSON.parse(rawBody);
    const finished = body.messages.some((message: { role: string; content: unknown }) =>
      message.role === 'tool' || typeof message.content === 'string' && message.content.startsWith('{"type":"tool_result"'));
    const native = !!body.tools?.length;
    const done = finished && body.tools?.some((tool: { function: { name: string } }) => tool.function.name === 'done');
    const name = done ? 'done' : 'browser';
    const args = done ? { summary: 'done' } : browserArgs;
    const delta = native && (!finished || done) ? { tool_calls: [{ index: 0, id: `call-${name}`, type: 'function',
      function: { name, arguments: JSON.stringify(args) } }] }
      : { content: native ? 'done' : JSON.stringify({ type: 'tool_call', name: finished ? 'done' : 'browser',
        arguments: finished ? { summary: 'done' } : browserArgs }) };
    return new Response(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: native && (!finished || done) ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`,
      { headers: { 'content-type': 'text/event-stream' } });
  });
  const options: SessionRunnerOpts = { dataDir, agentId: 'a', model: 'p:model', temperature: 0,
    toolNames: [], toolMode: 'selected', skillIds: ['browser'], workspace: 'data/agents/a/.workspace',
    sandboxLevel: 'project', native: true, allowAsk: false, allowDelegate: false };
  return { dataDir, executions, options, requestBodies };
}

test('SessionRunner forwards an explicit execution owner without a human session or HTTP tool bridge', async t => {
  const { executions, options } = await fixture(t);
  for (const ownerId of ['tide:a:task-session', 'team:human-session:member-1']) {
    const runner = new SessionRunner({ ...options, executionOwner: { scope: 'conversation', ownerId } });
    await runner.chat('fixture', [{ role: 'user', content: 'inspect browser' }], () => {});
    assert.equal(executions.at(-1)?.ownerId, ownerId);
  }
  assert.equal(executions.length, 2);
});

test('real team members keep separate browser ownership from their parent and each other', async t => {
  const { executions, options } = await fixture(t);
  const execute = memberExecutor({ ...options, sessionId: 'human-session' });
  for (const id of ['member-1', 'member-2']) await execute({ id, name: id, mission: 'inspect', rolePrompt: '',
    taskContext: '', constraints: '', lifecycle: 'active', context: [],
    permissions: { tools: [], skills: ['browser'], sandboxLevel: 'project' } }, 'inspect', async () => {},
    new AbortController().signal, { observe: () => {}, report: async () => ({ messageId: 'fixture', status: 'queued' }),
      inbox: async () => ({ messages: [], commit: async () => {} }) });
  assert.deepEqual(executions.map(input => input.ownerId), ['team:human-session:member-1', 'team:human-session:member-2']);
});

test('native and text delegates reach the browser capability with independent owners', async t => {
  const { executions, dataDir } = await fixture(t);
  const agent = (await loadAgent(dataDir, 'a'))!;
  const tools = [...await loadAgentToolDefs(dataDir, [], ['browser'], 'selected'), {
    name: 'done', description: 'done', parameters: { type: 'object', properties: { summary: { type: 'string' } } } }];
  const params = { dataDir, agent, model: 'p:model', tools, systemPrompt: 'fixture', task: 'inspect', context: '',
    sandboxSection: '', escalationNote: '', constraintsSection: '', maxRounds: 8,
    signal: new AbortController().signal, emitEvent: () => {}, parentSandboxLevel: 'project' as const };
  assert.equal((await runNativeSubAgent(params)).status, 'success');
  assert.equal((await runTextSubAgent(params)).status, 'success');
  assert.equal(executions.length, 2);
  assert.notEqual(executions[0].ownerId, executions[1].ownerId);
  assert.ok(executions.every(input => input.ownerId.startsWith('delegate:')));
});

const screenshotPNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aM9sAAAAASUVORK5CYII=';

test('the in-process browser screenshot returns a durable image in the requesting conversation only', async t => {
  const { dataDir } = await fixture(t);
  const frame = Buffer.from(screenshotPNG, 'base64');
  const observation = { scope: 'conversation' as const, ownerId: 'browser-session' };
  const mediaAccess = { dataDir, feature: 'monsoon' as const, target: { sessionId: observation.ownerId } };
  const capture = t.mock.method(browserRuntime, 'captureScreenshot', async () => ({ frame, result: 'revision: 2' }));
  const result = await execToolUnifiedOutcome({ dataDir, mediaAccess, tool: 'browser', agentId: 'a',
    args: { action: 'screenshot', revision: '1' }, observation });

  assert.equal(capture.mock.callCount(), 1);
  assert.equal(result.ok, true);
  assert.equal(result.result, 'revision: 2');
  assert.equal(result.inlineImages, undefined);
  assert.equal(result.toolImages?.length, 1);
  const image = result.toolImages![0];
  assert.deepEqual((await readToolImageBytes(dataDir, image)).data, frame);
  assert.deepEqual(recentToolImage(mediaAccess, image.id), image);
  assert.equal(recentToolImage({ ...mediaAccess, target: { sessionId: 'other-session' } }, image.id), undefined);
});

test('browser screenshot reaches model continuation as pixels or an explicit vision omission', async t => {
  const { options, requestBodies } = await fixture(t, { action: 'screenshot', revision: '1' });
  const frame = Buffer.from(screenshotPNG, 'base64');
  t.mock.method(browserRuntime, 'captureScreenshot', async () => ({ frame, result: 'revision: 2' }));
  for (const model of ['model', 'text-only']) {
    const runner = new SessionRunner({ ...options, model: `p:${model}`,
      executionOwner: { scope: 'conversation', ownerId: model } });
    await runner.chat('fixture', [{ role: 'user', content: 'look at the browser' }], () => {});
    const continuation = requestBodies.at(-1) ?? '';
    assert.match(continuation, /revision: 2/);
    if (model === 'model') {
      assert.ok(continuation.includes(`data:image/png;base64,${screenshotPNG}`));
    } else {
      assert.match(continuation, /当前模型不支持图片输入/);
      assert.ok(!continuation.includes(`data:image/png;base64,${screenshotPNG}`));
    }
  }
});
