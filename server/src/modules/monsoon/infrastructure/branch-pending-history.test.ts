import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { FileMonsoonSessionRepository } from './session-repository.js';
import { FileMonsoonTurnJournal } from './turn-journal.js';

test('branch freezes the visible journal prefix and exact context without moving the live journal', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-pending-branch-'));
  t.after(() => fs.rm(dir, { force: true, recursive: true }));
  const sessions = new FileMonsoonSessionRepository(dir);
  const journal = new FileMonsoonTurnJournal(dir);
  const agent = 'fixture', source = 'original', startedAt = '2026-01-02T00:01:02.000Z';
  await sessions.create({ id: source, agentId: agent, agentName: 'Fixture', title: 'Source', model: 'fixture',
    systemPrompt: '', createdAt: startedAt, updatedAt: startedAt, messages: [] });
  const run = await journal.begin(agent, source, 'live-run', 0);
  const context = [{ role: 'assistant', content: 'exact model checkpoint' }];
  const team = { type: 'team-activity', id: 'event-a', stage: 'reported', memberId: 'worker-a',
    runId: 'sub-run-a', reportId: 'report-a', timestamp: startedAt };
  for (const event of [
    { type: 'token', content: 'Partial answer' },
    { type: 'tool-call', tool: 'inspect', args: { name: 'fixture' } },
    { type: 'tool-result', result: 'observed', ok: true },
    team, team,
    { type: 'input-context', runId: 'live-run', checkpoint: { includedIds: [], closed: true, context } },
    { type: 'ask', question: 'Continue?', options: ['Yes'] },
  ]) await run.append(event);

  const copy = await sessions.branch(agent, source, 'branch');
  assert.ok(copy);
  assert.equal(copy.messages.length, 2);
  const [assistant, question] = copy.messages;
  assert.equal(assistant!.content, 'Partial answer');
  assert.equal(assistant!.inputRunId, assistant!.id);
  assert.notEqual(assistant!.id, 'live-run');
  assert.deepEqual(assistant!.nativeContext, context);
  assert.equal(assistant!.contextExact, true);
  assert.equal((assistant!.toolSteps as Array<{ result: string }>)[0]!.result, 'observed');
  const events = assistant!.activitySequence as Array<{ kind: string; event?: { memberId: string } }>;
  assert.deepEqual(events.map(event => event.kind), ['text', 'tool', 'team']);
  assert.notEqual(events[2]!.event!.memberId, 'worker-a');
  assert.deepEqual(question!.ask, { question: 'Continue?', options: ['Yes'], answered: false, sourceRunId: assistant!.id });
  assert.equal(assistant!.timestamp, question!.timestamp);
  assert.notEqual(assistant!.timestamp, new Date(0).toISOString());
  assert.ok(copy.messages.every(message => message.branchHistory && !message.streamingPhase));
  assert.deepEqual(await journal.pending(agent, 'branch', copy.messages, false), []);
  assert.equal((await journal.pending(agent, source, [], false)).length, 1);
  await run.append({ type: 'token', content: ' later source output' });
  assert.deepEqual((await sessions.get(agent, 'branch'))?.messages, copy.messages);
});

test('a branch replays a journaled acknowledgement after its earlier question regardless of run IDs', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-branch-journal-order-'));
  t.after(() => fs.rm(dir, { force: true, recursive: true }));
  const sessions = new FileMonsoonSessionRepository(dir);
  const journalDir = path.join(dir, 'agents', 'agent', 'sessions', 'original.runs');
  const first = '2026-01-01T12:00:00Z', second = '2026-01-01T12:01:00Z';
  await sessions.create({ id: 'original', agentId: 'agent', agentName: 'A', title: 'Source', model: 'model',
    systemPrompt: '', messages: [], createdAt: first, updatedAt: first });
  await fs.mkdir(journalDir);
  const write = (runId: string, startedAt: string, events: object[]) => fs.writeFile(path.join(journalDir, runId + '.ndjson'),
    [{ schemaVersion: 1, agentId: 'agent', sessionId: 'original', runId, baseMessageRevision: 0, startedAt }, ...events]
      .map(record => JSON.stringify(record)).join('\n') + '\n');
  await write('z-first', first, [{ type: 'ask', question: 'Start?' }]);
  await write('a-second', second, [{ type: 'reply-accepted', waitingRunId: 'z-first', answer: 'yes' },
    { type: 'token', content: 'started' }]);
  const branch = await sessions.branch('agent', 'original', 'branch');
  assert.ok(branch);
  assert.deepEqual(branch.messages.map(message => message.content), ['', 'Start?', 'started']);
  assert.deepEqual(branch.messages[1]?.ask,
    { question: 'Start?', answered: true, reply: 'yes', sourceRunId: branch.messages[0]!.id });
  assert.deepEqual(branch.messages.map(message => message.timestamp), [first, first, second]);
});
