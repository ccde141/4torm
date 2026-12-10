import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { executeSessionLoop } from './session-loop.js';
import { SessionRunner } from './session-runner.js';
import { persistToolOutcome } from '../shared/tool-media-store.js';
import { ConversationContextObservation } from './context-observation.js';
import type { SessionRunnerOpts } from './session-runner-contracts.js';
import type { CurrentInputEstimate } from '../shared/model-request-usage.js';
import type { ContextMessage } from '../shared/types.js';
import { createCompactionCaller } from '../shared/compaction/controller.js';
import { providerHttpError } from '../shared/provider-request-error.js';
import { estimateCurrentInput } from '../shared/llm-bridge.js';

test('a live session carries the image and original tool result across a subsequent status call', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'session-tool-prefix-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  await fs.writeFile(path.join(dataDir, 'providers.json'), JSON.stringify({ providers: [{ id: 'fixture', baseUrl: 'https://fixture.invalid/v1' }] }));
  const image = await persistToolOutcome(dataDir, { ok: true, result: 'read A.png', inlineImages: [{
    mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+kF8sAAAAASUVORK5CYII=',
  }] });
  const bodies: any[] = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    const first = bodies.length === 1;
    const delta = first ? { tool_calls: [{ index: 0, id: 'status-1', type: 'function',
      function: { name: 'fixture_status', arguments: '{}' } }] } : { content: 'done' };
    const event = { choices: [{ delta, finish_reason: first ? 'tool_calls' : 'stop' }] };
    return new Response('data: ' + JSON.stringify(event) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  });
  let executions = 0;
  const runner = new SessionRunner({ dataDir, agentId: 'fixture', model: 'fixture:model', temperature: 0, toolNames: [],
    toolMode: 'selected', skillIds: [], workspace: dataDir, sandboxLevel: 'project', native: true, memberTools: ['fixture_status'],
    extension: { definitions: [{ name: 'fixture_status', description: 'Read status', parameters: { type: 'object' } }],
      call: async () => { executions++; return 'run-42 completed'; } } });
  const result = await runner.chat('test', [{ role: 'user', content: 'Check status after inspecting A.png' },
    { role: 'assistant', content: '', toolCalls: [{ id: 'read-A', name: 'read_image', arguments: '{"filePath":"A.png"}' }] },
    { role: 'tool', content: image.result, toolCallId: 'read-A', toolImages: image.toolImages }], () => {});
  assert.equal(result.content, 'done');
  assert.equal(executions, 1);
  assert.equal(bodies.length, 2);
  assert.match(JSON.stringify(bodies[0].messages), /data:image\/png;base64/);
  assert.deepEqual(bodies[1].messages.slice(0, bodies[0].messages.length), bodies[0].messages);
  assert.equal(bodies[1].messages.at(-1).tool_call_id, 'status-1');
  assert.match(bodies[1].messages.at(-1).content, /run-42 completed/);
});

test('overflow recovery publishes the compacted input before the next prefill without replaying tools', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'session-loop-recovery-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const estimates: CurrentInputEstimate[] = [];
  const observation = new ConversationContextObservation(dataDir, 'fixture:model', 'run-a',
    estimate => estimates.push(estimate));
  const context: ContextMessage[] = [{ role: 'system', content: 'Keep working on the task' },
    ...Array.from({ length: 6 }, (_, index) => [
      { role: 'user' as const, origin: 'human' as const, content: `Direction ${index}` },
      { role: 'assistant' as const, content: 'Evidence '.repeat(2_000) },
    ]).flat()];
  const tools = [{ name: 'fixture_tool', description: 'Return fixture evidence', parameters: { type: 'object' } }];
  let calls = 0, executions = 0, summaries = 0, beforeRecovery = 0;
  const options: SessionRunnerOpts = { dataDir, agentId: 'agent-a', model: 'fixture:model',
    temperature: 0, toolNames: [], toolMode: 'selected', skillIds: [], workspace: dataDir,
    sandboxLevel: 'project', native: true, memberTools: ['fixture_tool'],
    extension: { definitions: tools, call: async () => { executions++; return 'Completed once'; } },
    llmTransform: (_base, _emit, rebase) => createCompactionCaller({ dataDir, area: 'monsoon',
      model: 'fixture:model', kind: 'conversation', protectedPrefixCount: 1,
      resolveSummaryBudget: async () => 200_000,
      summarize: async () => { summaries++; return 'The task remains active; earlier evidence was verified.'; },
      onCompacted: plan => rebase(plan.messages),
      llm: { call: async messages => {
        calls++;
        if (calls === 1) return { content: '', finishReason: 'tool_calls',
          toolCalls: [{ id: 'tool-once', name: 'fixture_tool', arguments: '{}' }] };
        if (calls === 2) {
          beforeRecovery = estimates.at(-1)!.tokens;
          throw providerHttpError(400, '{"error":{"code":"context_length_exceeded"}}');
        }
        const expected = await estimateCurrentInput({ dataDir, fullModelKey: 'fixture:model', messages, tools });
        assert.equal(estimates.at(-1)?.tokens, expected.tokens,
          'the refreshed estimate must be delivered before this request begins prefill');
        assert.ok(estimates.at(-1)!.tokens < beforeRecovery);
        assert.equal(messages.filter(message => message.toolCallId === 'tool-once').length, 1);
        return { content: 'Task complete', finishReason: 'stop' };
      } } }),
  };
  const result = await executeSessionLoop({ options, systemPrompt: context[0].content,
    messages: context, inputRuntime: null, observeContext: observation,
    signal: new AbortController().signal, emit: () => {}, setPendingRegistration: () => {},
    suspend: () => assert.fail('the fixture must not suspend') });
  assert.equal(result.content, 'Task complete');
  assert.equal(calls, 3); assert.equal(summaries, 1); assert.equal(executions, 1);
});
