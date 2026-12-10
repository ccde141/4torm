import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ConversationInputRuntime, snapshotContext } from './input-runtime.js';
import { compileModelMessages } from '../shared/model-request/compile.js';
import { readInputJournal } from './input-journal.js';
import { applyPendingInput } from '../shared/react/steering.js';
import type { ContextMessage } from '../shared/types.js';

test('missing checkpoint results stay unconfirmed on native and text transports, including old checkpoints', () => {
  const snapshot = snapshotContext([{ role: 'assistant', content: '', toolCalls: [{ id: 'a', name: 'work', arguments: '{}' }] }]);
  assert.equal(snapshot[1].toolOk, false);
  const options = { identity: { model: 'fixture', baseUrl: '' }, forwardToolNames: new Map<string, string>() };
  for (const history of [snapshot, snapshot.map(({ toolOk: _, ...message }) => message)]) {
    assert.match(String(compileModelMessages(history, options).at(-1)?.content), /^Error: /);
    const tail = compileModelMessages(history, { ...options, toolTransport: 'text' }).at(-1);
    assert.equal(JSON.parse(String(tail?.content)).ok, false);
  }
});

test('compaction rebases input checkpoints so archived tools are not replayed', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-input-rebase-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const owner = { agentId: 'agent-test', sessionId: 'session-test', runId: 'run-test' };
  const runtime = new ConversationInputRuntime(dataDir, owner, () => {});
  const messages: ContextMessage[] = [{ role: 'system', content: 'prompt' },
    { role: 'user', content: 'old question' }];
  runtime.bind(messages);
  messages.splice(1, 1, { role: 'system', content: 'summary' });
  runtime.rebase(messages.length);
  messages.push({ role: 'assistant', content: 'new answer' });
  await runtime.finish();
  assert.deepEqual((await readInputJournal(dataDir, owner)).checkpoint?.context,
    [{ role: 'assistant', content: 'new answer' }]);
});

test('runtime saves ordered human input with its exact context and fences input on stop', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-input-runtime-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const owner = { agentId: 'agent-test', sessionId: 'session-test', runId: 'run-test' };
  const events: unknown[] = [];
  const runtime = new ConversationInputRuntime(dataDir, owner, event => events.push(event));
  const messages: ContextMessage[] = [{ role: 'system', content: 'private baseline' }];
  runtime.bind(messages);
  await runtime.submit({ id: 'one', content: 'new direction' });
  applyPendingInput({ messages, steering: runtime.steering });
  await runtime.beforeModel();
  const journal = await readInputJournal(dataDir, owner);
  assert.deepEqual(journal.checkpoint?.context, [
    { role: 'user', content: 'new direction', origin: 'human', humanInputId: 'one' },
  ]);
  assert.deepEqual(journal.checkpoint?.includedIds, ['one']);
  assert.equal(events.some(value => (value as { type: string }).type === 'input-context'), true);
  runtime.stop();
  await assert.rejects(runtime.submit({ id: 'two', content: 'too late' }));
  await runtime.finish();
  assert.equal((await readInputJournal(dataDir, owner)).checkpoint?.closed, true);
});

test('runtime close retains pending input without adding it to model history', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-input-runtime-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const owner = { agentId: 'agent-test', sessionId: 'session-test', runId: 'run-test' };
  const runtime = new ConversationInputRuntime(dataDir, owner, () => {});
  const messages: ContextMessage[] = [];
  runtime.bind(messages);
  await runtime.submit({ id: 'one', content: 'unconsumed' });
  await runtime.finish();
  const journal = await readInputJournal(dataDir, owner);
  assert.equal(journal.entries.length, 1);
  assert.deepEqual(journal.checkpoint?.includedIds, []);
  assert.deepEqual(messages, []);
});

test('skipped tool events identify the first pending input that interrupted execution', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-input-skip-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const owner = { agentId: 'agent-test', sessionId: 'session-test', runId: 'run-test' };
  const events: unknown[] = [];
  const runtime = new ConversationInputRuntime(dataDir, owner, event => events.push(event));
  runtime.bind([]);
  await runtime.submit({ id: 'first', content: 'change direction' });
  await runtime.submit({ id: 'second', content: 'one more thing' });
  runtime.steering.onSkipped?.('run_command', 'skipped');
  assert.deepEqual(events.at(-1), { type: 'input-skipped', tool: 'run_command', reason: 'skipped', inputId: 'first' });
  await runtime.finish();
});

test('closing a suspended batch pairs unresolved native tools only in the saved copy', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-input-runtime-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const owner = { agentId: 'agent-test', sessionId: 'session-test', runId: 'ask-run' };
  const runtime = new ConversationInputRuntime(dataDir, owner, () => {});
  const messages: ContextMessage[] = [];
  runtime.bind(messages);
  messages.push({ role: 'assistant', content: '', toolCalls: [{ id: 'ask-1', name: 'ask', arguments: '{}' }] });
  await runtime.submit({ id: 'late', content: 'not the answer to ask' });
  await runtime.finish();
  assert.equal(messages.length, 1);
  const saved = (await readInputJournal(dataDir, owner)).checkpoint!.context;
  assert.equal(saved[1]?.toolCallId, 'ask-1');
  assert.match(saved[1].content, /not completed/i);
});
