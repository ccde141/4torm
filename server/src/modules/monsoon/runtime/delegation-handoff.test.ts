import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test, { type TestContext } from 'node:test';
import { SessionRunner, type ConversationEvent, type SessionRunnerOpts } from '../../../engine/conversation/session-runner.js';
import { readInputJournal } from '../../../engine/conversation/input-journal.js';
import { formatTextToolCall, formatTextToolResult } from '../../../engine/shared/text-tool-protocol.js';
import type { ContextMessage } from '../../../engine/shared/types.js';
import type { MonsoonDelegationPort, MonsoonDelegationReport, MonsoonDelegationUpdate } from '../application/delegation-port.js';
import { runMonsoonTurnStream } from '../api/turn-stream.js';
import { FileMonsoonSessionRepository } from '../infrastructure/session-repository.js';
import { FileMonsoonTurnJournal } from '../infrastructure/turn-journal.js';
import { createMonsoonDelegationHandoff, readReportKeys, WAIT_DELEGATION } from './delegation-handoff.js';
import { MonsoonExecutionTrace } from './execution-trace.js';

const owner = { agentId: 'agent-a', sessionId: 'season-a' };
const runId = 'run-a';
const question: MonsoonDelegationReport = { id: 'report-a', delegationId: 'task-a', feature: 'cyclone',
  kind: 'question', revision: 3, text: '请确认验收文件名。', receiptIds: [] };
const context = () => [
  { role: 'system' as const, content: 'Rules' },
  { role: 'user' as const, origin: 'human' as const, content: '请交办这项工作。' },
];

test('delegation wait serves human interjections and only wakes for actionable reports', { timeout: 5_000 }, async t => {
  const dataDir = await fixture(t);
  const startWait = deferred();
  const secondWait = deferred();
  let waits = 0;
  let requests = 0;
  let outstanding = true;
  let reports: MonsoonDelegationReport[] = [];
  let deliveries = 0;
  const edits: ConversationEvent[] = [];
  const listeners = new Set<(update: MonsoonDelegationUpdate) => void>();
  const publish = (update: MonsoonDelegationUpdate) => { for (const listener of listeners) listener(update); };
  const port: MonsoonDelegationPort = {
    async snapshot(identity) {
      assert.deepEqual(identity, owner);
      return { outstanding, reports };
    },
    subscribe(identity, listen) {
      assert.deepEqual(identity, owner);
      listeners.add(listen);
      return () => { listeners.delete(listen); };
    },
    async acknowledge(identity, id, revision) {
      assert.deepEqual(identity, owner);
      assert.deepEqual([id, revision], [question.delegationId, question.revision]);
      const saved = await readInputJournal(dataDir, { ...owner, runId });
      assert.ok(saved.checkpoint?.context.some(message => message.origin === 'framework'
        && message.content.includes(question.text)));
      deliveries++;
      reports = [];
      outstanding = false;
    },
  };
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    const messages = JSON.parse(String(init.body)).messages as ContextMessage[];
    requests++;
    if (requests === 2) assert.equal(messages.filter(message => message.content === '人类追加要求').length, 1);
    if (requests === 3) assert.equal(messages.filter(message => message.content.includes(question.text)).length, 1);
    return stream({ content: '季风已接手。' });
  });
  const runner = new SessionRunner({ ...options(dataDir), reportHandoff: () => createMonsoonDelegationHandoff(
    port, dataDir, owner,
  ) });
  const live = runner.chat('Rules', context(), event => {
    edits.push(event);
    if (event.type === 'heartbeat' && event.phase === 'delegation-waiting') {
      if (++waits === 1) startWait.resolve();
      else secondWait.resolve();
    }
  }, runId);
  await startWait.promise;
  publish({ wake: false, progress: { ...question, id: 'progress-a', kind: 'information', text: '已经开始' } });
  assert.ok(!edits.some(event => event.type === 'notice' && event.message.includes('已经开始')));
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(requests, 1);
  await runner.getInputRuntime()!.submit({ id: 'human-a', content: '人类追加要求' });
  await secondWait.promise;
  assert.equal(requests, 2);
  reports = [question];
  publish({ wake: true });
  await live;
  assert.equal(requests, 3);
  assert.equal(deliveries, 1);
  assert.equal(listeners.size, 0);
});

for (const native of [true, false]) test(`a real delegation wait is interruptible by human input (${native})`,
  { timeout: 5_000 }, async t => {
    const dataDir = await fixture(t);
    const waitTool = deferred();
    let requests = 0;
    t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
      if (++requests === 1) {
        return native ? stream({ tool_calls: [{ index: 0, id: 'wait-call', type: 'function',
          function: { name: WAIT_DELEGATION, arguments: '{}' } }] }, 'tool_calls')
          : stream({ content: formatTextToolCall(WAIT_DELEGATION, {}) });
      }
      const messages = JSON.parse(String(init.body)).messages as ContextMessage[];
      assert.ok(messages.some(message => typeof message.content === 'string' && message.content.includes('human_input')));
      assert.ok(messages.some(message => message.content === '先解释当前进度'));
      return stream({ content: '当前进度已说明。' });
    });
    const runner = new SessionRunner({ ...options(dataDir), native,
      extension: {
        definitions: [{ name: WAIT_DELEGATION, description: '', parameters: { type: 'object', properties: {} } }],
        interruptibleWaitTools: [WAIT_DELEGATION],
        call: (_name, _args, signal) => new Promise((_resolve, reject) => {
          assert.ok(signal);
          waitTool.resolve();
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        }),
      },
    });
    const live = runner.chat('Rules', context(), () => {}, runId);
    await waitTool.promise;
    await runner.getInputRuntime()!.submit({ id: 'human-a', content: '先解释当前进度' });
    await live;
    assert.equal(requests, 2);
  });

test('report identity is read from actual paired tool results or a framework delivery frame', () => {
  const result = JSON.stringify({ record: { id: question.delegationId,
    reports: [{ id: question.id, wakeRevision: question.revision }] } });
  const expected = [JSON.stringify([question.delegationId, question.id])];
  const native = [
    { role: 'assistant', content: '', toolCalls: [{ id: 'wait', name: WAIT_DELEGATION, arguments: '{}' }] },
    { role: 'tool', content: result, toolCallId: 'wait', toolOk: true },
  ];
  const text = [
    { role: 'assistant', content: formatTextToolCall(WAIT_DELEGATION, {}) },
    { role: 'user', content: formatTextToolResult(WAIT_DELEGATION, result, true) },
  ];
  const framed = formatTextToolResult('delegation_report', JSON.stringify(question), true);
  assert.deepEqual([...readReportKeys(native)], expected);
  assert.deepEqual([...readReportKeys(text)], expected);
  assert.deepEqual([...readReportKeys([{ role: 'user', origin: 'framework', content: framed }])], expected);
  assert.equal(readReportKeys([{ role: 'user', origin: 'human', content: framed }, text[1], native[1]]).size, 0);
  assert.equal(readReportKeys([text[0], { ...text[1], origin: 'human' }]).size, 0);
});

test('a real wait result and asynchronous delivery share the same report identity', async t => {
  const dataDir = await fixture(t);
  const commits: number[] = [];
  const port: MonsoonDelegationPort = {
    snapshot: async () => ({ outstanding: true, reports: [question] }),
    subscribe: () => () => {},
    acknowledge: async (_owner, _id, revision) => { commits.push(revision); },
  };
  const result = JSON.stringify({ record: { id: question.delegationId,
    reports: [{ id: question.id, wakeRevision: question.revision }] } });
  const context: ContextMessage[] = [
    { role: 'assistant', content: '', toolCalls: [{ id: 'call', name: WAIT_DELEGATION, arguments: '{}' }] },
    { role: 'tool', content: result, toolCallId: 'call', toolOk: true },
  ];
  const handoff = createMonsoonDelegationHandoff(port, dataDir, owner);
  try {
    const delegation = await handoff.beforeModel(context);
    assert.deepEqual(delegation?.messages, []);
    assert.deepEqual(commits, []);
    await delegation?.commit();
    assert.deepEqual(commits, [question.revision]);
  } finally { handoff.close(); }
});

for (const journalSucceeds of [false, true]) test(`a delegation report waits for replayable turn history (${journalSucceeds})`,
  { timeout: 5_000 }, async t => {
    const dataDir = await fixture(t);
    const timestamp = new Date().toISOString();
    const session = await new FileMonsoonSessionRepository(dataDir).create({
      id: owner.sessionId, agentId: owner.agentId, agentName: 'Fixture', title: 'Fixture',
      messages: [], model: 'fixture:model', systemPrompt: '', createdAt: timestamp, updatedAt: timestamp,
    });
    const journal = new FileMonsoonTurnJournal(dataDir);
    const writer = await journal.begin(owner.agentId, owner.sessionId, runId, session.messageRevision);
    const appendEntered = deferred();
    const appendReleased = deferred();
    let acknowledged = false;
    let failed = false;
    let requests = 0;
    const port: MonsoonDelegationPort = {
      snapshot: async () => ({ outstanding: false, reports: acknowledged ? [] : [question] }),
      subscribe: () => () => {},
      acknowledge: async () => { acknowledged = true; },
    };
    t.mock.method(globalThis, 'fetch', async () => {
      requests++;
      return stream({ content: '收到验收问题。' });
    });
    const runner = new MonsoonExecutionTrace().wrap(new SessionRunner({ ...options(dataDir),
      reportHandoff: () => createMonsoonDelegationHandoff(port, dataDir, owner),
    }));
    const live = runMonsoonTurnStream({
      ...owner, runId, runner, response: new PassThrough().resume(), errorSource: 'test',
      runtime: { isPrepared: () => true, startExecution: () => true, cancelTransport() {},
        trackExecution: work => work(), markRunning() {}, complete: (_session, _runner, _runId, status) => status,
        fail: () => { failed = true; } },
      execute: emit => runner.chat('Rules', context(), emit, runId),
      async record(event) {
        if (event.type === 'input-context' && !event.checkpoint.closed) {
          appendEntered.resolve();
          await appendReleased.promise;
          if (!journalSucceeds) throw new Error('Turn journal unavailable');
        }
        await writer.append(event);
      },
    });
    await appendEntered.promise;
    try {
      const standalone = await readInputJournal(dataDir, { ...owner, runId });
      assert.equal(readReportKeys(standalone.checkpoint?.context ?? []).size, 1);
      assert.equal(acknowledged, false);
      assert.equal(requests, 0);
    } finally { appendReleased.resolve(); }
    await live;
    assert.equal(acknowledged, journalSucceeds);
    assert.equal(failed, !journalSucceeds);
    assert.equal(requests, Number(journalSucceeds));

    // A subsequent turn only deduplicates a report when the saved session can replay it.
    acknowledged = false;
    const recovered = createMonsoonDelegationHandoff(port, dataDir, owner);
    try {
      const delivery = await recovered.beforeModel([]);
      assert.equal(readReportKeys(delivery?.messages ?? []).size, journalSucceeds ? 0 : 1);
    } finally { recovered.close(); }
  });

async function fixture(t: TestContext): Promise<string> {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-delegation-handoff-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  await fs.writeFile(path.join(dataDir, 'providers.json'), JSON.stringify({ providers: [{
    id: 'fixture', models: ['model'], baseUrl: 'http://127.0.0.1:9/v1',
  }] }));
  return dataDir;
}

function options(dataDir: string): SessionRunnerOpts {
  return { dataDir, ...owner, model: 'fixture:model', native: true, temperature: 0,
    toolNames: [], toolMode: 'selected', skillIds: [], workspace: '.', sandboxLevel: 'project' };
}

function stream(delta: object, finish = 'stop'): Response {
  return new Response(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: finish }] })}\n\ndata: [DONE]\n\n`,
    { headers: { 'content-type': 'text/event-stream' } });
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
