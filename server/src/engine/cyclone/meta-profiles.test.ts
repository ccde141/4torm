import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildCycloneChairMeta, buildCycloneSeatMeta, CYCLONE_CHAIR_RULES } from './meta-profiles.js';
import { buildChairPrompt, buildSeatSystemPrompt } from './seat-prompt.js';
import { buildSupervisorPrompt } from './supervisor-prompt.js';
import { addSeat } from './seat-store.js';
import { createRoom } from './room-store.js';
import { createWorkshop } from './workshop-store.js';
import type { LoadedAgent } from '../shared/agent-loader.js';

test('气旋工位按私聊、群聊和联络区分当前身份', () => {
  const solo = buildCycloneSeatMeta({ kind: 'solo' }, '项目甲', '校对');
  const room = buildCycloneSeatMeta({ kind: 'room', title: '评审会', mode: 'plan', topic: '边界', roster: '校对' }, '项目甲', '校对');
  const contact = buildCycloneSeatMeta({ kind: 'contact', fromTitle: '研究工位' }, '项目甲', '校对');

  for (const prompt of [solo, room, contact]) {
    assert.match(prompt, /工作室「项目甲」/);
    assert.doesNotMatch(prompt, /老板|下属/);
  }
  assert.match(solo, /固定工位.*独立私聊上下文/);
  assert.match(room, /评审会（plan 模式）.*话题.*边界/);
  assert.match(contact, /此刻没有人类在场/);
  assert.match(contact, /研究工位/);
});

test('气旋会长保持独立判断并理解人类处境', () => {
  const meta = buildCycloneChairMeta({ agentName: '参谋甲', workshopTitle: '项目甲', roomTitle: '评审会',
    mode: 'plan', topic: '边界', roster: '研究工位' });
  const prompt = `${meta}\n${CYCLONE_CHAIR_RULES}`;
  assert.match(prompt, /私人参谋/);
  assert.match(prompt, /理解人类处境但不迎合/);
  assert.match(prompt, /没有任何工具/);
  assert.match(prompt, /共识.*分歧/);
  assert.match(prompt, /漏看了关键前提或代价/);
  assert.match(prompt, /追问/);
  assert.match(prompt, /排序/);
  assert.doesNotMatch(prompt, /拥有真实的工具/);
});

const agent: LoadedAgent = {
  id: 'agent-a', name: 'Agent A', model: 'provider:model', rolePrompt: '待核验的证据先记下来。', temperature: 0.7,
  promptProfile: 'balanced', tools: [], toolMode: 'selected', skills: [], workspace: '', sandboxLevel: 'relaxed',
};

test('零工具会长只用角色视角、会议资料与职责给出私聊建议', async t => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), '4torm-cyclone-chair-prompt-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const workshop = await createWorkshop(dataDir);
  const seat = await addSeat(dataDir, workshop.id, { agentId: agent.id, title: '后端' });
  const room = await createRoom(dataDir, workshop.id, { participantSeatIds: [seat.id] });
  const prompt = (await buildChairPrompt(dataDir, workshop.id, room, workshop, agent)).systemMessage.content;
  assert.match(prompt, /在场工位与职责[\s\S]+后端/);
  assert.match(prompt, /没有任何工具/);
  assert.match(prompt, /你的思考视角与谈吐/);
  assert.equal(prompt.match(/## 4torm 身份边界与工区坐标/g)?.length, 1);
  assert.match(prompt, /气旋 · 群聊助理私聊/);
  assert.doesNotMatch(prompt, /框架导航|高级功能区与使用时机|## 可用工具|JSON 调用信封|拥有真实的工具/);
  const creative = (await buildChairPrompt(dataDir, workshop.id, room, workshop,
    { ...agent, promptProfile: 'creative' })).systemMessage.content;
  assert.ok(creative.startsWith(agent.rolePrompt));
  assert.match(creative, /能力边界（高于任何角色设定）/);
});

test('主管和工位原生模式省去工具目录，文本模式仍提供实际目录', async t => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), '4torm-cyclone-role-prompt-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const workshop = await createWorkshop(dataDir);
  const seat = await addSeat(dataDir, workshop.id, { agentId: agent.id, title: '后端', rolePrompt: '工位自定义角色' });
  const supervisor = { id: 'supervisor', title: '主管', agentId: agent.id, rolePrompt: '', messages: [],
    revision: 0, memory: [], memoryRevision: 0, createdAt: '', updatedAt: '' };
  const toolDefs = [{ name: 'fixture_tool', description: '只出现在工具目录里的测试描述' }];
  for (const native of [true, false]) {
    const system = buildSeatSystemPrompt({ dataDir, workshopId: workshop.id, agent, seat, toolDefs,
      native, wsRelPath: 'workspace' });
    const manager = buildSupervisorPrompt(dataDir, workshop.id, supervisor, agent, toolDefs, native);
    for (const prompt of [system, manager]) {
      assert.doesNotMatch(prompt, /4torm 框架导航|高级功能区与使用时机|能力扩展/);
      assert.equal(prompt.includes(toolDefs[0].description), !native);
      assert.equal(prompt.includes('## 可用工具'), !native);
      assert.equal(prompt.match(/## 4torm 身份边界与工区坐标/g)?.length, 1);
    }
    assert.match(system, /气旋 · 工作室固定工位/);
    assert.match(manager, /气旋 · 工作室主管/);
    assert.match(system, /消息来源与权威边界/);
    assert.match(system, /【仅同步讨论信息，暂不执行】.*不擅自改文件/);
    assert.match(system, /无前缀的直接消息.*人类亲口指令/);
    assert.match(system, /## 固定工位工作法（常驻岗位制）[\s\S]+开工先摸底，不失忆[\s\S]+可接手交付/);
    assert.match(manager, /不能跨工作室管理/);
    assert.match(manager, /先划归属，清晰分工.*共享文件\/模块的写入归属/);
    assert.match(manager, /并进抽检，严格把关.*抽检核对产物内容与证据.*写明验收缺口/);
    assert.match(manager, /compact_collaboration_seat[\s\S]+compact_collaboration_room[\s\S]+public[\s\S]+chair/);
    assert.doesNotMatch(system, /register_tool/);
    const withRegistration = buildSeatSystemPrompt({ dataDir, workshopId: workshop.id, agent, seat,
      toolDefs: [...toolDefs, { name: 'register_tool', description: '登记' }], native, wsRelPath: 'workspace' });
    assert.match(withRegistration, /register_tool.*人类确认/);
  }

  const opts = { dataDir, workshopId: workshop.id, seat, toolDefs, native: true, wsRelPath: 'workspace' };
  const rigorous = buildSeatSystemPrompt({ ...opts, agent: { ...agent, promptProfile: 'rigorous' } });
  const balanced = buildSeatSystemPrompt({ ...opts, agent });
  const creative = buildSeatSystemPrompt({ ...opts, seat: { ...seat, overrideAgentRole: true },
    agent: { ...agent, promptProfile: 'creative' } });
  assert.match(rigorous, /先核现状、接口与既有代码，精准最小修改，改完验证/);
  assert.match(balanced, /目标清晰就干脆推进落盘/);
  assert.doesNotMatch(balanced, /用 ask 精准一问/);
  const coordinated = buildSeatSystemPrompt({ ...opts, agent, contactTargets: [{ title: '同事', duty: '实现接口' }],
    toolDefs: [...toolDefs, { name: 'ask', description: '' }, { name: 'contact', description: '' },
      { name: 'dispatch', description: '' }] });
  assert.match(coordinated, /关键缺口或需人类拍板时用 ask 精准一问/);
  assert.match(coordinated, /同事协同与交办单.*写清背景、目标产物路径与验收标准/);
  assert.ok(creative.startsWith('工位自定义角色'));
  assert.ok(!creative.includes(agent.rolePrompt));
  assert.match(creative, /消息来源与权威边界/);
  assert.match(creative, /有独立判断、敢提建设性异议/);
  assert.ok(buildSupervisorPrompt(dataDir, workshop.id, supervisor, { ...agent, promptProfile: 'creative' },
    toolDefs, true).startsWith(agent.rolePrompt));
});
