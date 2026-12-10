import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createMeetingSession } from '../../../engine/tradewind/execution/meeting-session.js';
import { activeMeetings } from '../../../engine/tradewind/nodes/meeting.js';
import type { Orchestrator } from '../../../engine/tradewind/orchestrator/index.js';
import { getMeetingFileName, getMeetingRoundUsageFileName, getMeetingsDir } from '../../../engine/tradewind/foundation/archive-paths.js';
import { tradewindRunDir } from '../../../services/data-paths.js';
import { finishTradewindStart, forgetTradewindExecution, reserveTradewindExecution } from '../../../services/tradewind-execution-registry.js';
import { readAgentMeetingConversation } from './agent-meeting-read.js';

test('归档会议可按轮次读取公共内容，私聊未归档时明确报错', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tradewind-agent-meeting-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const runDir = tradewindRunDir(dataDir, 'wf-1', 'exec-1');
  const meetingsDir = getMeetingsDir(runDir);
  await fs.mkdir(meetingsDir, { recursive: true });
  await fs.writeFile(path.join(runDir, 'meta.json'), JSON.stringify({
    workflowId: 'wf-1', executionId: 'exec-1', status: 'done',
  }));
  for (const round of [1, 2]) {
    await fs.writeFile(path.join(meetingsDir, getMeetingFileName('review', round)), JSON.stringify([
      { speaker: '成员', content: `第${round}轮`, timestamp: round, reasoning: 'private' },
    ]));
  }
  const input = { workflowId: 'wf-1', executionId: 'exec-1', nodeId: 'review',
    scope: 'public' as const, limit: 8 };
  const latest = await readAgentMeetingConversation(dataDir, input);
  assert.equal(latest.round, 2);
  assert.equal(latest.messages[0].content, '第2轮');
  assert.equal(latest.tokenUsage, undefined);
  const usage = { promptTokens: 18, completionTokens: 2, totalTokens: 20 };
  await fs.writeFile(path.join(meetingsDir, getMeetingRoundUsageFileName('review', 2)),
    JSON.stringify({ calls: 1, reportedCalls: 1, latest: usage, total: usage }));
  const withUsage = await readAgentMeetingConversation(dataDir, input);
  assert.deepEqual(withUsage.tokenUsage?.latest, usage);
  const first = await readAgentMeetingConversation(dataDir, { ...input, round: 1 });
  assert.equal(first.messages[0].content, '第1轮');
  assert.equal(JSON.stringify(first).includes('private'), false);
  await assert.rejects(() => readAgentMeetingConversation(dataDir,
    { ...input, scope: 'chair' }), /私聊未归档/);
  await assert.rejects(() => readAgentMeetingConversation(dataDir,
    { ...input, executionId: 'exec-2' }), /归档不存在/);
});

test('活动会议返回真实轮次、座次、待加入节点与发言来源，归档保留公开来源', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tradewind-live-meeting-'));
  const input = { workflowId: 'wf-live', executionId: 'exec-live', nodeId: 'review',
    scope: 'public' as const, limit: 8 };
  const runDir = tradewindRunDir(dataDir, input.workflowId, input.executionId);
  const participant = (nodeId: string) => ({ nodeId, agentId: `agent-${nodeId}`, label: nodeId });
  const current = [participant('reviewer'), participant('writer')];
  const candidate = participant('designer');
  const session = createMeetingSession({ ...input, meetingLabel: '评审', chairAgentId: 'agent-chair',
    participants: current, topic: '发布' });
  session.phase = 'discussion';
  session.round = 3;
  const opener = { speaker: 'coordinator:tradewind', actor: { type: 'agent' as const, id: 'coordinator:tradewind' },
    content: '请核对交付', timestamp: 1 };
  session.publicDisplayHistory = [opener];
  session.chairMessages = [{ role: 'user', content: 'private' }];
  const slot = reserveTradewindExecution(dataDir, input.workflowId);
  slot.orchestrator = { getWorkflowId: () => input.workflowId, getExecutionId: () => input.executionId,
    isRunning: () => true } as Orchestrator;
  finishTradewindStart(slot);
  activeMeetings.set(input.nodeId, { ...input, dataDir, runDir, session, configuredParticipants: [candidate, ...current],
    resolve() {}, workspace: dataDir, signal: new AbortController().signal, roundAbort: new AbortController(),
    roundIdentity: { runId: 'round-3', startedAt: new Date().toISOString() }, compactArchiveDir: dataDir, teamRoster: [] });
  t.after(async () => {
    activeMeetings.delete(input.nodeId, input.executionId);
    slot.orchestrator = null;
    forgetTradewindExecution(input.workflowId, dataDir);
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const live = await readAgentMeetingConversation(dataDir, input);
  assert.equal(live.round, 3);
  assert.equal(live.runId, 'round-3');
  assert.equal(live.phase, 'discussion');
  assert.equal(live.busy, true);
  assert.equal(live.chairAgentId, 'agent-chair');
  assert.equal(live.chairNodeId, null);
  assert.deepEqual(live.participantOrder, ['reviewer', 'writer']);
  assert.deepEqual(live.candidateNodeIds, ['designer']);
  assert.deepEqual(live.messages, [opener]);
  const directory = getMeetingsDir(runDir);
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(runDir, 'meta.json'), JSON.stringify(input));
  await fs.writeFile(path.join(directory, getMeetingFileName(input.nodeId, 2)), JSON.stringify({
    publicMessages: [opener], chairMessages: session.chairMessages,
  }));
  const archived = await readAgentMeetingConversation(dataDir, { ...input, round: 2 });
  assert.equal(archived.phase, 'archived');
  assert.equal(archived.runId, undefined);
  assert.deepEqual(archived.messages, [opener]);
});
