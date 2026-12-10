import assert from 'node:assert/strict';
import test from 'node:test';
import type { LoadedAgent } from '../shared/agent-loader.js';
import { buildRoomDispatchGuidance, buildSeatContactSystemPrompt, buildSeatRoomSystemPrompt } from './seat-prompt.js';

const agent: LoadedAgent = {
  id: 'agent-a', name: 'Agent A', model: 'provider:model', rolePrompt: '', temperature: 0.7,
  promptProfile: 'balanced', tools: [], toolMode: 'selected', skills: [], workspace: '', sandboxLevel: 'relaxed',
};
const seat = {
  id: 'seat-a', title: '架构', rolePrompt: '', agentId: agent.id,
  messages: [], createdAt: '', updatedAt: '',
};
const toolDefs = [{ name: 'read_file', description: '读取文件' }];

test('群聊提示词仅在人类授意时同步，得到明确执行指令才派活', () => {
  const guidance = buildRoomDispatchGuidance('架构', [
    { title: '架构', duty: '维护总体设计' },
    { title: '后端', duty: '实现接口' },
  ]);

  assert.match(guidance, /默认纯讨论.*除非人类明确授意.*绝不要主动调用.*同步信息或派发任务/);
  assert.match(guidance, /群聊核心纪律（项目站会节奏）[\s\S]+站会式增量，对接口曝风险.*接口依赖、潜在冲突或反例/);
  assert.match(guidance, /【仅同步讨论信息，暂不执行】.*只传达信息/);
  assert.match(guidance, /【人类明确要求执行】.*人类原话/);
  assert.match(guidance, /默认指你自己的固定工位「架构」/);
  assert.doesNotMatch(guidance, /优先主动调用 dispatch|事项明显属于另一工位/);
});

test('群聊完整提示词标出实际同桌顺序，只在议程内简短核实', () => {
  const prompt = buildSeatRoomSystemPrompt({
    dataDir: 'C:/tmp/4torm-data', workshopId: 'workshop-a', seat, agent,
    toolDefs, native: false, wsRelPath: 'data/cyclone/workshop-a/workspace', topic: '目录调查',
    participants: [{ id: 'seat-b', title: '测试', duty: '核验' }, { id: seat.id, title: seat.title, duty: '维护总体设计' }],
  });
  assert.match(prompt, /1\. 测试.*核验[\s\S]+2\. 架构.*维护总体设计/);
  assert.match(prompt, /第 2\/2 席/);
  assert.match(prompt, /简短核实/);
  assert.doesNotMatch(prompt, /优先.*主动.*派发|### dispatch\b/);
});

test('群聊与联络继承精简身份，目录只进入文本协议', () => {
  for (const native of [false, true]) {
    const creative = { ...agent, rolePrompt: '只陈述证据。', promptProfile: 'creative' as const };
    const room = buildSeatRoomSystemPrompt({
      dataDir: 'C:/tmp/4torm-data', workshopId: 'workshop-a', seat, agent: creative,
      toolDefs, native, wsRelPath: 'data/cyclone/workshop-a/workspace', topic: '评审',
    });
    const contact = buildSeatContactSystemPrompt({
      dataDir: 'C:/tmp/4torm-data', workshopId: 'workshop-a', seat, agent: creative,
      toolDefs, native, wsRelPath: 'data/cyclone/workshop-a/workspace', fromTitle: '后端',
    });
    assert.match(room, /气旋 · 工作室群聊讨论/);
    assert.match(contact, /气旋 · 工位点对点联络/);
    assert.match(contact, /切勿反向联络「后端」/);
    for (const prompt of [room, contact]) {
      assert.ok(prompt.startsWith(creative.rolePrompt));
      assert.equal(prompt.match(/## 4torm 身份边界与工区坐标/g)?.length, 1);
      assert.doesNotMatch(prompt, /4torm 功能区认知|## 4torm 框架导航|高级功能区与使用时机|能力扩展/);
      assert.equal(prompt.includes('## 可用工具'), !native);
      assert.equal(prompt.includes('读取文件'), !native);
    }
  }
});

test('没有工具的群聊与联络副本不宣称可访问框架导航', () => {
  const room = buildSeatRoomSystemPrompt({
    dataDir: 'C:/tmp/4torm-data', workshopId: 'workshop-a', seat, agent,
    toolDefs: [], native: true, wsRelPath: 'data/cyclone/workshop-a/workspace', topic: '评审',
  });
  const contact = buildSeatContactSystemPrompt({
    dataDir: 'C:/tmp/4torm-data', workshopId: 'workshop-a', seat, agent,
    toolDefs: [], native: true, wsRelPath: 'data/cyclone/workshop-a/workspace', fromTitle: '后端',
  });
  assert.doesNotMatch(room, /## 4torm 框架导航/);
  assert.doesNotMatch(room, /多步骤执行优先交给固定工位/);
  assert.doesNotMatch(contact, /## 4torm 框架导航/);
});
