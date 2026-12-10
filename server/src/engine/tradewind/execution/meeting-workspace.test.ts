import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { resolveToolTransportContract } from '../../../model-runtime/config/tool-transport-contract.js';
import { backgroundExecutions } from '../../../services/background-execution.js';
import { agentRolePromptFile, tradewindWorkspaceDir } from '../../../services/data-paths.js';
import { handleChair, handleEnd, handleMeetingOpen, handleSpeak } from './meeting-handlers.js';
import { createMeetingSession } from './meeting-session.js';

function modelReply(delta: Record<string, unknown>, finishReason = 'stop'): Response {
  return new Response(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: finishReason }] })}\n\ndata: [DONE]\n\n`,
    { headers: { 'content-type': 'text/event-stream' } });
}

for (const nativeMode of ['native', 'text'] as const) {
  test(`meeting roles use the workflow workspace without ${nativeMode} background controls`, async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tradewind-meeting-workspace-'));
    const dataDir = path.join(root, 'isolated-data');
    const privateDir = path.join(root, 'private-agent-workspace');
    const workspace = tradewindWorkspaceDir(dataDir, 'review-workflow');
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    await fs.mkdir(path.join(dataDir, 'agents'), { recursive: true });
    await fs.writeFile(path.join(dataDir, 'agents', 'registry.json'), JSON.stringify({
      reviewer: { name: 'Reviewer', model: 'fixture:reviewer', config: {
        workspace: privateDir, tools: ['read_file', 'run_command'], toolMode: 'selected',
        promptProfile: 'creative',
      } },
    }));
    const roleFile = agentRolePromptFile(dataDir, 'reviewer');
    await fs.mkdir(path.dirname(roleFile), { recursive: true });
    await fs.writeFile(roleFile, 'Use the voice of a field reviewer.');
    const provider = { id: 'fixture', baseUrl: 'https://meeting-workspace.invalid/v1', models: ['reviewer'] };
    await fs.writeFile(path.join(dataDir, 'providers.json'), JSON.stringify({ providers: [{ ...provider,
      ...(nativeMode === 'text' ? { toolTransports: { reviewer: { status: 'text-required', checkedAt: 'fixture',
        fingerprint: resolveToolTransportContract(provider, 'reviewer').fingerprint } } } : {}),
    }] }));
    const certFile = path.join(root, 'bridge-fixture.pem');
    await fs.writeFile(certFile, 'The loopback HTTP fixture does not use a TLS certificate.\n');
    let finishJob!: (result: string) => void;
    const job = new Promise<string>(resolve => { finishJob = resolve; });
    t.after(() => finishJob('Fixture cleanup'));
    const wait = t.mock.method(backgroundExecutions, 'wait', async () => {
      assert.fail('the meeting must not await the background job');
    });
    let executionId = '';
    const bridgeRequests: Array<{
      workspaceDirOverride: string; tool: string; includeBackgroundControlHint?: boolean;
      observation: { scope: 'conversation'; ownerId: string };
    }> = [];
    const bridge = createServer(async (request, response) => {
      let body = '';
      for await (const chunk of request) body += chunk;
      const input: typeof bridgeRequests[number] = JSON.parse(body);
      bridgeRequests.push(input);
      response.setHeader('content-type', 'application/json');
      if (input.tool === 'run_command') {
        const started = await backgroundExecutions.start({
          ...input.observation, graceMs: 0, label: 'fixture', run: () => job,
        });
        executionId = started.executionId;
        response.end(JSON.stringify({ result: `executionId: ${executionId}` }));
      } else {
        response.end(JSON.stringify({ result: 'Shared file evidence.' }));
      }
    });
    await new Promise<void>(resolve => bridge.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise<void>(resolve => bridge.close(() => resolve())));
    const address = bridge.address();
    assert.ok(address && typeof address !== 'string');
    const overrides = { TOOL_BRIDGE_URL: `http://127.0.0.1:${address.port}`,
      FOURTORM_INTERNAL_CERT_FILE: certFile, FOURTORM_INTERNAL_TOKEN: 'fixture' };
    for (const [name, value] of Object.entries(overrides)) {
      const previous = process.env[name];
      process.env[name] = value;
      t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
    }

    const requestKinds: string[] = [];
    let phase = 'opening';
    let publicRequests = 0;
    t.mock.method(globalThis, 'fetch', async (_input, init) => {
      const { messages, stream, tools } = JSON.parse(String(init?.body));
      const prompt = messages[0].content;
      assert.ok(prompt.includes(workspace), `${phase} uses the workflow workspace`);
      assert.ok(!prompt.includes(privateDir), `${phase} omits the agent's private workspace`);
      assert.equal(Boolean(tools?.length), phase === 'public' && nativeMode === 'native');
      assert.doesNotMatch(prompt, /框架导航|平等的协作者|拥有真实的工具/);
      assert.equal(prompt.split('## 4torm 身份边界与工区坐标').length - 1, ['public', 'chair'].includes(phase) ? 1 : 0);
      if (phase !== 'minutes') assert.match(prompt, /^Use the voice of a field reviewer\./);
      if (phase === 'public') {
        assert.match(prompt, /第 1\/1 位/);
        assert.match(prompt, /用角色自己的视角和语气/);
        assert.ok(messages.some((message: { content: string }) => message.content.startsWith('[系统信息] Review the shared evidence.')));
        assert.ok(messages.some((message: { content: string }) => message.content === '[人类] Review evidence.txt'));
      } else {
        assert.match(prompt, /没有任何工具/);
      }
      if (phase === 'chair') assert.match(prompt, /Use the voice of a field reviewer\./);
      if (phase === 'minutes') assert.match(prompt, /一、已拍板的共识与结论[\s\S]+二、关键分歧与最终取舍[\s\S]+三、交接给下游的明确输入与约束/);
      assert.doesNotMatch(prompt, /inspect_execution|wait_execution|terminate_execution/);
      assert.doesNotMatch(JSON.stringify(tools ?? []), /inspect_execution|wait_execution|terminate_execution/);
      requestKinds.push(phase);
      if (phase !== 'public' || ++publicRequests === 4) {
        if (phase === 'public') {
          assert.match(messages.at(-1).content, /工具未在本轮授权|tool is not authorized for this turn/);
        }
        const content = `Fixture ${phase} response`;
        return stream ? modelReply({ content }) : Response.json({ choices: [
          { message: { content }, finish_reason: 'stop' },
        ] });
      }
      if (publicRequests === 2) assert.match(messages.at(-1).content, /Shared file evidence/);
      if (publicRequests === 3) assert.ok(messages.at(-1).content.includes(executionId));
      const calls = [
        { name: 'read_file', args: { filePath: './evidence.txt' } },
        { name: 'run_command', args: { command: 'unused-fixture-command' } },
        { name: 'wait_execution', args: { executionId, timeoutMs: '30000' } },
      ];
      const { name, args } = calls[publicRequests - 1];
      return nativeMode === 'native' ? modelReply({ tool_calls: [{ index: 0, id: `tool-${publicRequests}`, type: 'function',
        function: { name, arguments: JSON.stringify(args) } }] }, 'tool_calls')
        : modelReply({ content: JSON.stringify({ type: 'tool_call', name, arguments: args }) });
    });
    const session = createMeetingSession({ executionId: 'execution-a', workflowId: 'review-workflow', workspace,
      nodeId: 'meeting-a', meetingLabel: 'Review', chairAgentId: 'reviewer', topic: 'Evidence',
      participants: [{ nodeId: 'reviewer-a', agentId: 'reviewer', label: 'Reviewer' }] });
    await handleMeetingOpen({ dataDir, session, envelopeContent: 'Review the shared evidence.' });
    phase = 'public';
    await handleSpeak({ dataDir, session, workspace: privateDir, humanMessage: 'Review evidence.txt' });
    assert.ok(session.publicMessages.some(message => message.content === 'Fixture public response'));
    assert.equal(wait.mock.callCount(), 0);
    assert.equal(backgroundExecutions.inspect(executionId, 'conversation', bridgeRequests[1].observation.ownerId)?.status, 'running');
    phase = 'chair';
    await handleChair({ dataDir, session, humanMessage: 'Summarize the evidence' });
    phase = 'minutes';
    await handleEnd({ dataDir, session });
    assert.deepEqual(requestKinds, ['opening', 'public', 'public', 'public', 'public', 'chair', 'minutes']);
    assert.deepEqual(bridgeRequests.map(input => input.tool), ['read_file', 'run_command']);
    for (const input of bridgeRequests) {
      assert.equal(input.workspaceDirOverride, workspace);
      assert.equal(input.includeBackgroundControlHint, false);
      assert.deepEqual(input.observation, { scope: 'conversation', ownerId: 'tradewind:review-workflow:execution-a:meeting-a:reviewer' });
    }
  });
}
