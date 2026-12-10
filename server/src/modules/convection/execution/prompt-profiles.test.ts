import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { LoadedAgent } from '../../../engine/shared/agent-loader.js';
import { createRunPlan } from '../domain/run-plan.js';
import type { ConvectionSessionData } from '../infrastructure/session-store.js';
import { buildAgentMessages } from './participant-context.js';
import { buildConvectionChairPrompt, buildConvectionParticipantRole, PARTICIPANT_DISCIPLINE } from './prompt-profiles.js';

const participant: LoadedAgent = {
  id: 'maker', name: '讲故事的人', model: 'demo:model', rolePrompt: '从人物的选择入手，像在圆桌边说话。',
  promptProfile: 'creative', temperature: 0.7, tools: [], toolMode: 'selected', skills: [],
  workspace: 'workspace', sandboxLevel: 'project',
};
const roster = new Map([['reviewer', { ...participant, id: 'reviewer', name: '校订者' }]]);

test('对流三档共用圆桌议事法，独特构想以角色开场', () => {
  const role = participant.rolePrompt;
  const rigorous = buildConvectionParticipantRole(role, 'rigorous');
  const balanced = buildConvectionParticipantRole(role, 'balanced');
  const creative = buildConvectionParticipantRole(role, 'creative');
  assert.match(rigorous, /专盯方案里的前提漏洞、边界失效与真实代价/);
  assert.match(balanced, /拉齐现实约束与可行路径，有理有据地表达独立判断/);
  assert.ok(creative.startsWith(role));
  assert.match(creative, /带着角色自身的审美标准与鲜明立场发言.*尖锐问题或反直觉的新角度/);
  assert.match(PARTICIPANT_DISCIPLINE, /严禁用“完全同意前一位、补充几点”的空话开场/);
  assert.match(PARTICIPANT_DISCIPLINE, /立靶拆靶.*反例、边界条件或二阶后果/);
  assert.match(PARTICIPANT_DISCIPLINE, /显式亮改判条件.*在什么前提或证据下我会改判/);
  assert.match(PARTICIPANT_DISCIPLINE, /给后位留出切入面/);
  assert.match(PARTICIPANT_DISCIPLINE, /2-3 个互斥的可拍板选项 \+ 核心代价对比 \+ 推荐倾向与触发条件/);
  assert.match(PARTICIPANT_DISCIPLINE, /真实执行边界优先/);
  assert.match(PARTICIPANT_DISCIPLINE, /调用过程、思考与准备过程仅自己可见/);
});

test('对流会议助理是理解处境但不迎合的私人参谋', () => {
  const prompt = buildConvectionChairPrompt({
    chairName: '助理甲', topic: '发布方案',
    rolePrompt: '用项目风险分析的视角坦率表达。',
  });
  assert.match(prompt, /私人参谋/);
  assert.match(prompt, /会议助理「助理甲」/);
  assert.match(prompt, /不参与公共发言/);
  assert.match(prompt, /理解人类当下的处境与纠结/);
  assert.match(prompt, /不以迎合代替判断/);
  assert.match(prompt, /发布方案/);
  assert.match(prompt, /没有任何工具执行能力、工作区访问权或长期记忆读写权/);
  assert.match(prompt, /场内观察记录，不是人类给你的私聊指令/);
  assert.match(prompt, /严禁输出伪造的命令、工具调用或执行结果/);
  assert.match(prompt, /## 参谋四板斧[\s\S]+画分歧地图[\s\S]+给下一轮追问弹药[\s\S]+独立亮底牌[\s\S]+直击盲区/);
  assert.match(prompt, /## 你的思考视角与谈吐\n用项目风险分析的视角坦率表达/);
  assert.match(prompt, /能力边界（高于任何角色设定）/);
  assert.equal(prompt.match(/## 4torm 身份边界与工区坐标/g)?.length, 1);
  assert.match(prompt, /对流 · 会议助理私聊/);
  const creative = buildConvectionChairPrompt({ chairName: '助理甲', topic: '发布方案',
    rolePrompt: '创作视角', promptProfile: 'creative' });
  assert.ok(creative.startsWith('创作视角'));
  assert.equal(creative.match(/## 4torm 身份边界与工区坐标/g)?.length, 1);
  assert.doesNotMatch(prompt, /你拥有真实的工具和执行环境|4torm 功能区认知|4torm 框架导航|能力扩展|可用工具|JSON 调用信封/);
});

test('对流区分已压缩的旧式发言、摘要标记和中断记录，并使用实际席次而非默认成员顺序', async t => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'convection-prompt-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const session: ConvectionSessionData = { id: 'fixture', title: '故事', chairAgentId: 'chair', topic: '人物选择',
    participantAgentIds: ['maker', 'reviewer'], chairMessages: [], createdAt: '', updatedAt: '',
    publicMessages: [
      { speaker: '系统', agentId: 'reviewer', content: '压缩摘要', timestamp: 1, compactionId: 'compact' },
      { speaker: '校订者', agentId: 'reviewer', content: '中断草稿', timestamp: 2, execution: { status: 'stopped' } },
      { speaker: '人类', content: '说说看', timestamp: 3 },
    ],
    runPlan: createRunPlan('run', ['maker', 'reviewer'], { mode: 'round', speakerIds: ['reviewer', 'maker'] }),
  };
  session.runPlan!.steps[0].state = 'failed';
  session.runPlan!.currentStepIndex = 1;
  const initial = (await buildAgentMessages(dataDir, session, participant, true, roster)).messages[0].content;
  assert.match(initial, /本场会议首次开场/);
  assert.match(initial, /校订者 → 讲故事的人（你是本轮第 2\/2 位）/);
  assert.match(initial, /还没有正式发表的成员观点.*提出要讨论的核心问题/);
  assert.doesNotMatch(initial, /作为后续席位，点名回应|第 1\/1 轮|4torm 功能区认知|4torm 框架导航|可用工具|该给代码/);
  session.publicDisplayHistory = [{ speaker: '旧式发言人', content: '旧版没有 Agent ID 的正式发言', timestamp: 1 }];
  const continuation = (await buildAgentMessages(dataDir, session, participant, false, roster)).messages[0].content;
  assert.ok(continuation.startsWith(participant.rolePrompt));
  assert.equal(continuation.match(/## 4torm 身份边界与工区坐标/g)?.length, 1);
  assert.match(continuation, /对流 · 多 Agent 圆桌讨论/);
  assert.match(continuation, /本会议已有前序讨论记录，这是人类新发起的一轮讨论/);
  assert.match(continuation, /承接已有讨论，提出这轮要推进的核心问题/);
  assert.doesNotMatch(continuation, /作为后续席位，点名回应|第 1\/1 轮|本场会议首次开场发言|4torm 功能区认知|4torm 框架导航|该给代码/);
  const singleSeatMulti = createRunPlan('run-2', ['maker'], { mode: 'multi' });
  singleSeatMulti.roundIndex = 2;
  singleSeatMulti.currentStepIndex = 1;
  session.runPlan = singleSeatMulti;
  const final = (await buildAgentMessages(dataDir, session, participant, true)).messages[0].content;
  assert.match(final, /你是本轮第 1\/1 位[\s\S]+本轮是本次连跑的收口轮.*可拍板/);
});
