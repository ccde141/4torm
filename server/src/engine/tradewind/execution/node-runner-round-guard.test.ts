import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { NodeRunner, type MessageSource } from './node-runner';
import { EnvelopeDraft } from './envelope-draft.js';

const runner = fs.readFileSync('src/engine/tradewind/execution/node-runner.ts', 'utf8');
function createRunner(): NodeRunner {
  return new NodeRunner({
    dataDir: '', workflowId: 'wf-test', executionId: 'exec-test',
    nodeId: 'agent-node', agentId: 'agent', model: 'test', temperature: 0,
    toolNames: [], skillIds: [], workspace: '', sandboxLevel: 'project', systemPrompt: 'test',
    signal: new AbortController().signal,
  });
}

function activateRound(runner: NodeRunner, source: MessageSource, runId = 'round-current'): AbortController {
  const roundAbort = new AbortController();
  Object.assign(runner, {
    busy: true,
    currentRoundSource: source,
    roundAbort,
    roundIdentity: { runId, source, startedAt: '2026-09-30T00:00:00.000Z' },
  });
  return roundAbort;
}

test('信封与联络轮不能通过节点停止接口中止', () => {
  assert.match(runner, /private currentRoundSource: MessageSource \| null = null/);
  assert.match(runner, /canAbortRound\(\): boolean\s*\{[^}]*currentRoundSource === 'human'/s);
  assert.match(runner, /abortRound\(runId: string\): boolean/);
});

test('暂停只接受承载交付义务的轮次', () => {
  assert.match(runner, /pause\(runId: string\): boolean\s*\{[^}]*currentRoundSource === 'human'[^}]*return false/s);
});

test('运行时只允许人类轮停止', () => {
  const nodeRunner = createRunner();
  const envelopeAbort = activateRound(nodeRunner, 'envelope');
  assert.equal(nodeRunner.abortRound('round-current'), false);
  assert.equal(envelopeAbort.signal.aborted, false);

  const humanAbort = activateRound(nodeRunner, 'human');
  assert.equal(nodeRunner.abortRound('round-stale'), false);
  assert.equal(humanAbort.signal.aborted, false);
  assert.equal(nodeRunner.abortRound('round-current'), true);
  assert.equal(humanAbort.signal.aborted, true);
});

test('运行时只允许信封与联络轮暂停', () => {
  const nodeRunner = createRunner();
  const humanAbort = activateRound(nodeRunner, 'human');
  assert.equal(nodeRunner.pause('round-current'), false);
  assert.equal(humanAbort.signal.aborted, false);

  const contactAbort = activateRound(nodeRunner, 'contact');
  assert.equal(nodeRunner.pause('round-stale'), false);
  assert.equal(contactAbort.signal.aborted, false);
  assert.equal(nodeRunner.pause('round-current'), true);
  assert.equal(contactAbort.signal.aborted, true);
});

test('节点快照公开当前轮次身份与来源', () => {
  const nodeRunner = createRunner();
  activateRound(nodeRunner, 'human');
  assert.deepEqual(nodeRunner.getRoundIdentity(), {
    runId: 'round-current', source: 'human', startedAt: '2026-09-30T00:00:00.000Z',
  });
  assert.equal(nodeRunner.getSnapshot().runId, 'round-current');
  assert.match(runner, /roundSource\?: MessageSource \| null/);
  Object.assign(nodeRunner, { pausedMsg: { source: 'envelope', content: 'paused delivery' } });
  assert.equal(nodeRunner.getSnapshot().roundSource, 'human');
  Object.assign(nodeRunner, { busy: false, currentRoundSource: null, roundIdentity: null });
  assert.equal(nodeRunner.getSnapshot().roundSource, 'envelope');
});

test('运行状态探针不复制对话和轮次事件', () => {
  const nodeRunner = createRunner();
  activateRound(nodeRunner, 'contact');
  Object.assign(nodeRunner as unknown as { events: object }, {
    events: { getRoundLog: () => { throw new Error('轮次日志不应被状态探针读取'); } },
  });
  assert.deepEqual(nodeRunner.getRuntimeState(), {
    busy: true, paused: false, roundSource: 'contact', runId: 'round-current',
  });
});

test('出站信封投影只返回有限条结构化草稿，保留总数且不修改真实条目', () => {
  const runner = createRunner();
  assert.equal(runner.getOutgoingDraft(), undefined);
  const draft = new EnvelopeDraft();
  Object.assign(runner, { outgoingDraft: draft });
  assert.deepEqual(runner.getOutgoingDraft(), { entries: [], totalEntries: 0 });
  draft.add('首项结论');
  const longEntry = `${'x'.repeat(511)}🐱尾部`;
  draft.add(longEntry);
  for (let index = 0; index < 12; index++) draft.add(`信封条目 ${index}`);

  const snapshot = runner.getOutgoingDraft()!;
  assert.equal(snapshot.totalEntries, 14);
  assert.equal(snapshot.entries.length, 12);
  assert.deepEqual(snapshot.entries[0], { id: 'e1', text: '首项结论' });
  assert.deepEqual(snapshot.entries[1], { id: 'e2', text: 'x'.repeat(511), truncated: true });
  snapshot.entries[0].text = '不可修改原草稿';
  assert.deepEqual(draft.list()[0], { id: 'e1', text: '首项结论' });
  assert.deepEqual(draft.list()[1], { id: 'e2', text: longEntry });
  draft.remove('e1');
  assert.equal(runner.getOutgoingDraft()?.entries[0].id, 'e2');
});
