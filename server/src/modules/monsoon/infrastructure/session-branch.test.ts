import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { TeamStore } from '../../../engine/conversation/team/store.js';
import { createTeamHandoff } from '../../../engine/conversation/team/handoff.js';
import type { TeamRuntime } from '../../../engine/conversation/team/runtime.js';
import { monsoonRecallSources } from '../runtime/recall-adapter.js';
import { FileMonsoonSessionRepository } from './session-repository.js';
import { readConversationAttachment, saveConversationAttachment } from './attachments.js';

const agentId = 'agent-demo', original = 'original', target = 'agent-demo-branch';
const timestamp = '2026-01-01T00:00:00.000Z';
const source = { id: original, agentId, agentName: 'Demo', title: 'Topic', messages: [], model: 'demo',
  systemPrompt: 'prompt', createdAt: timestamp, updatedAt: timestamp };

test('branch preserves independent team history, remaps receipts, and starts with no inherited work or runtime', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-session-branch-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const sessions = new FileMonsoonSessionRepository(dir);
  const team = new TeamStore(dir, { agentId, sessionId: original });
  const permissions = { tools: [], skills: [], sandboxLevel: 'project' as const };
  const spec = { name: 'Review', mission: 'Check', taskContext: '', constraints: '', rolePrompt: '', permissions };
  const member = await team.create(spec, permissions), active = await team.create(spec, permissions);
  const run = await team.start(member.id, 'check', permissions, 'first');
  await team.checkpoint(member.id, run.id, [{ role: 'assistant', content: 'member transcript' }]);
  const report = await team.finish(member.id, run.id, 'completed', 'done');
  const activeRun = await team.start(active.id, 'working', permissions, 'second');
  await team.mailbox().send(active.id, activeRun.id, 'to-main', 'pending', 'mail');
  const ref = await saveConversationAttachment(dir, agentId, original, { name: 'one.png', mimeType: 'image/png',
    dataUrl: 'data:image/png;base64,iVBORw0KGgo=' });
  const toolImage = { id: 'global-media-id', name: 'tool.png', mimeType: 'image/png', size: 8 };
  const args = { memberId: member.id, runId: run.id, reportId: report.id };
  await sessions.create({ ...source, tier: 'archived', messages: [
    { id: 'prompt', role: 'user', content: 'a prompt', timestamp, images: [ref] },
    { id: 'main-run', inputRunId: 'main-run', role: 'assistant', content: 'original prose ' + report.id, timestamp,
      activitySequence: [{ kind: 'team', event: { id: 'team-event', stage: 'reported', ...args } }],
      toolSteps: [{ tool: 'team_read', args, result: JSON.stringify({ id: report.id, memberId: member.id }), toolImages: [toolImage] }] },
    { id: 'marker', type: 'compact-marker', role: 'system', content: 'summary', timestamp },
  ] });
  const root = path.join(dir, 'agents', agentId, 'sessions');
  await fs.writeFile(path.join(root, original + '.taskboard.json'), JSON.stringify({
    goal: 'Review', tasks: [{ id: 'task-original', title: 'Review design', status: 'done' }], revision: 2, updatedAt: 1234,
  }));
  for (const suffix of ['runs', 'inputs']) await fs.mkdir(path.join(root, original + '.' + suffix));
  const [copy, retried] = await Promise.all([sessions.branch(agentId, original, target), sessions.branch(agentId, original, target)]);
  assert.ok(copy && retried);
  assert.equal(copy.incarnation, retried.incarnation);
  assert.equal(copy.branchedFromSessionId, original);
  assert.equal(copy.tier, 'unassigned');
  const board = JSON.parse(await fs.readFile(path.join(root, target + '.taskboard.json'), 'utf8'));
  assert.notEqual(board.tasks[0].id, 'task-original');
  assert.deepEqual([board.tasks[0].title, board.tasks[0].status, board.revision], ['Review design', 'done', 2]);
  assert.equal(copy.messages.length, 3);
  assert.ok(copy.messages.every(m => m.branchHistory));
  const branchTeam = new TeamStore(dir, { agentId, sessionId: target });
  const saved = await branchTeam.recoverInterrupted();
  assert.equal(saved.members[1]?.run?.status, 'snapshot');
  assert.equal(saved.reports.length, 1);
  assert.equal(saved.members[0]?.context[0]?.content, 'member transcript');
  assert.equal(saved.messages?.[0]?.status, 'queued');
  assert.equal(saved.messages?.[0]?.branchHistory, true);
  const duplicate = saved.reports[0]!;
  assert.notEqual(duplicate.id, report.id);
  assert.notEqual(duplicate.memberId, member.id);
  assert.notEqual(duplicate.runId, run.id);
  assert.equal(saved.members[0]!.id, duplicate.memberId);
  assert.equal(saved.members[0]!.run!.id, duplicate.runId);
  assert.equal(copy.messages[1]!.content, 'original prose ' + report.id);
  assert.equal(copy.messages[1]!.inputRunId, copy.messages[1]!.id);
  assert.notEqual(copy.messages[1]!.id, 'main-run');
  const event = (copy.messages[1]!.activitySequence as Array<{ event: typeof args }>)[0]!.event;
  assert.equal(event.reportId, duplicate.id);
  assert.equal(event.memberId, duplicate.memberId);
  const step = (copy.messages[1]!.toolSteps as Array<{ result: string; toolImages: unknown[] }>)[0]!;
  assert.deepEqual(JSON.parse(step.result), { id: duplicate.id, memberId: duplicate.memberId });
  assert.deepEqual(step.toolImages, [toolImage]);
  const notifications = createTeamHandoff({ store: branchTeam } as TeamRuntime);
  assert.deepEqual(await notifications.notifications([]), []);
  const work = monsoonRecallSources(dir);
  await work.sync(agentId);
  assert.deepEqual((await work.list(agentId)).filter(record => record.kind === 'work').map(record => record.sessionId), [original]);
  const append = { id: 'new-marker', role: 'system', type: 'compact-marker', content: 'new work', timestamp };
  await sessions.replace({ ...copy, messages: [...copy.messages, append] }, copy.revision, 'content');
  await work.sync(agentId);
  assert.equal((await work.list(agentId)).filter(r => r.kind === 'work' && r.sessionId === target).length, 1);
  for (const suffix of ['runs', 'inputs']) await assert.rejects(fs.access(path.join(root, target + '.' + suffix)), { code: 'ENOENT' });
  assert.equal((await team.read()).members[1]!.run?.status, 'running');
  await sessions.delete(agentId, original);
  const imageId = (copy.messages[0]!.images as Array<{ id: string }>)[0]!.id;
  assert.notEqual(imageId, ref.id);
  assert.equal((await readConversationAttachment(dir, agentId, target, imageId)).data.length, 8);
  assert.equal((await branchTeam.read()).reports[0]?.content, 'done');
});

test('branch failures preserve primary and existing sidecars; invalid or already-owned targets cannot be overwritten', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-branch-failure-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const sessions = new FileMonsoonSessionRepository(dir);
  const root = path.join(dir, 'agents', agentId, 'sessions');
  await sessions.create(source);
  for (const name of [original, '../evil', '_index', 'CON.txt', 'x.taskboard']) {
    await assert.rejects(async () => sessions.branch(agentId, original, name));
  }
  await fs.writeFile(path.join(root, target + '.taskboard.json'), '{"saved":true}');
  await assert.rejects(() => sessions.branch(agentId, original, target));
  assert.equal(await fs.readFile(path.join(root, target + '.taskboard.json'), 'utf8'), '{"saved":true}');
  await fs.mkdir(path.join(root, original + '.team'));
  await fs.writeFile(path.join(root, original + '.team', 'state.json'), 'corrupt');
  await assert.rejects(() => sessions.branch(agentId, original, 'target-two'), /TEAM_CORRUPT/);
  assert.deepEqual((await sessions.list(agentId)).map(session => session.id), [original]);
  await sessions.create({ ...source, id: 'existing', branchedFromSessionId: original });
  await assert.rejects(() => sessions.branch(agentId, original, 'existing'), /会话已经存在/);
});

test('retries finish publishing a frozen branch with already-installed sidecars', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-branch-resume-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const sessions = new FileMonsoonSessionRepository(dir);
  const saved = await sessions.create(source);
  const root = path.join(dir, 'agents', agentId, 'sessions');
  const staging = path.join(root, '.branch-' + target + '.staging');
  const owner = JSON.stringify([agentId, original, saved.incarnation, target]);
  const frozen = { ...saved, id: target, title: 'frozen', branchedFromSessionId: original };
  await fs.mkdir(staging);
  await fs.writeFile(path.join(staging, 'owner'), owner);
  await fs.writeFile(path.join(staging, 'publish'), JSON.stringify(['attachments', 'json']));
  await fs.writeFile(path.join(staging, 'json'), JSON.stringify(frozen));
  await fs.mkdir(path.join(root, target + '.attachments'));
  await fs.writeFile(path.join(root, target + '.attachments', 'already.png'), 'saved');
  assert.equal((await sessions.branch(agentId, original, target))?.title, 'frozen');
  assert.equal(await fs.readFile(path.join(root, target + '.attachments', 'already.png'), 'utf8'), 'saved');
  await assert.rejects(fs.access(staging), { code: 'ENOENT' });
  // A crash just after committing the primary can leave only the reservation files.
  await fs.mkdir(staging);
  await fs.writeFile(path.join(staging, 'owner'), owner);
  await fs.writeFile(path.join(staging, 'publish'), JSON.stringify(['json']));
  assert.equal((await sessions.branch(agentId, original, target))?.title, 'frozen');
  await assert.rejects(fs.access(staging), { code: 'ENOENT' });
});
