import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CollaborationRouter } from '../../../engine/collaboration/router.js';
import type { CollaborationContext } from '../../../engine/collaboration/contracts.js';
import { createMeetingSession } from '../../../engine/tradewind/execution/meeting-session.js';
import { getMeetingFileName, getMeetingsDir } from '../../../engine/tradewind/foundation/archive-paths.js';
import { activeMeetings } from '../../../engine/tradewind/nodes/meeting.js';
import { createTradewindFeature } from '../api/factory.js';

test('explicit meeting compaction waits for a durable summary, rejects a concurrent reset, and clears only its requested scope', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-context-commands-'));
  const previousFetch = globalThis.fetch;
  const executionId = 'execution', nodeId = 'meeting', workflowId = 'workflow';
  const runDir = path.join(dataDir, 'run');
  const archiveDir = path.join(runDir, 'backup');
  let release!: () => void;
  const providerMayFinish = new Promise<void>(resolve => { release = resolve; });
  t.after(async () => {
    release(); globalThis.fetch = previousFetch;
    activeMeetings.delete(nodeId, executionId);
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  await fs.mkdir(path.join(dataDir, 'agents'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'agents', 'registry.json'), JSON.stringify({
    chair: { name: '测试会长', model: 'p:chair' },
  }));
  await fs.writeFile(path.join(dataDir, 'providers.json'), JSON.stringify({ providers: [
    { id: 'p', baseUrl: 'https://summary.test/v1', models: ['chair'], nativeMode: 'text' },
  ] }));
  const session = createMeetingSession({ nodeId, meetingLabel: '评审', chairAgentId: 'chair', participants: [], topic: '归档' });
  session.phase = 'discussion';
  session.publicMessages = Array.from({ length: 6 }, (_, index) => [
    { speaker: '人类', content: `原始公开记录${index}`.repeat(300), timestamp: index * 2 + 1 },
    { speaker: '草稿人', content: `公开回复${index}`.repeat(300), timestamp: index * 2 + 2 },
  ]).flat();
  session.chairMessages = [{ role: 'user', content: '私聊要保留' }];
  activeMeetings.set(nodeId, {
    session, dataDir, runDir, executionId, workflowId, workspace: dataDir, compactArchiveDir: archiveDir,
    signal: new AbortController().signal, roundAbort: null, roundIdentity: null,
    configuredParticipants: [], resolve() {}, teamRoster: [],
  });
  let modelStarted!: () => void;
  const providerStarted = new Promise<void>(resolve => { modelStarted = resolve; });
  globalThis.fetch = async () => {
    modelStarted();
    await providerMayFinish;
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: '审核完成摘要' },
      finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
  };
  const router = new CollaborationRouter([createTradewindFeature({ dataDir }).module]);
  const actor: CollaborationContext = {
    actor: { type: 'agent', id: 'coordinator:tradewind', actingAs: 'human' }, audience: 'agent',
    enabledFeatures: new Set(['tradewind']), permissions: new Set(['observe', 'intervene']), requestId: 'fixture',
  };
  const admin: CollaborationContext = { ...actor, permissions: new Set(['observe', 'administer']) };
  const invoke = (method: string, ctx: CollaborationContext, scope: 'public' | 'chair' = 'public') => router.invoke({
    feature: 'tradewind', method, input: { executionId, nodeId, scope },
  }, ctx) as Promise<{ status: string; messagesBefore: number; messagesAfter: number; summaryUpdated: boolean; archiveId?: string }>;
  await assert.rejects(invoke('resetWorkflowMeeting', actor), /未获准|无权|不向|权限/);
  let completed = false;
  const compact = invoke('compactWorkflowMeeting', actor).then(receipt => { completed = true; return receipt; });
  await Promise.race([providerStarted, compact]);
  assert.equal(completed, false);
  assert.equal(session.busy, true);
  await assert.rejects(invoke('resetWorkflowMeeting', admin), /会议轮次仍在进行/);
  release();
  const receipt = await compact;
  const file = path.join(getMeetingsDir(runDir), getMeetingFileName(nodeId, session.round));
  const archived = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.equal(receipt.status, 'completed');
  assert.equal(receipt.messagesBefore, 12);
  assert.equal(receipt.messagesAfter, archived.activePublicMessages.length);
  assert.equal(receipt.summaryUpdated, true);
  assert.match(archived.activePublicMessages[0].content, /审核完成摘要/);
  const reset = await invoke('resetWorkflowMeeting', admin);
  const beforeReset = JSON.parse(await fs.readFile(path.join(archiveDir, reset.archiveId!), 'utf8'));
  assert.equal(reset.status, 'completed');
  assert.ok(beforeReset.publicMessages.length);
  assert.equal(beforeReset.chairMessages, undefined);
  const afterReset = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.deepEqual(afterReset.activePublicMessages, []);
  assert.equal(afterReset.chairMessages[0].content, '私聊要保留');
  await assert.rejects(invoke('compactWorkflowMeeting', actor, 'chair'), /暂无更早的可压缩内容/);
  session.chairMessages.push(...Array.from({ length: 6 }, (_, index) => [
    { role: 'user' as const, content: `私聊记录${index}`.repeat(600) },
    { role: 'assistant' as const, content: `私聊回复${index}`.repeat(600) },
  ]).flat());
  const chairReceipt = await invoke('compactWorkflowMeeting', actor, 'chair');
  const activeChair = JSON.parse(await fs.readFile(path.join(runDir, `chair-context-${nodeId}.json`), 'utf8'));
  assert.equal(chairReceipt.status, 'completed');
  assert.equal(chairReceipt.messagesBefore, 13);
  assert.equal(chairReceipt.messagesAfter, activeChair.context.length);
  assert.equal(chairReceipt.summaryUpdated, true);
  assert.match(activeChair.context[0].content, /审核完成摘要/);
  session.phase = 'ended';
  const chairReset = await invoke('resetWorkflowMeeting', admin, 'chair');
  assert.equal(chairReset.status, 'completed');
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(runDir, `chair-context-${nodeId}.json`), 'utf8')), []);
});
