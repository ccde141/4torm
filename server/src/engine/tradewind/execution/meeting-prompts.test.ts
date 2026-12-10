import assert from 'node:assert/strict';
import type { LoadedAgent } from '../../shared/agent-loader';
import { createMeetingSession } from './meeting-session';
import {
  buildMeetingAgentPrompt,
  buildMeetingChairSystem,
  buildOpeningPromptNoHistory,
  buildOpeningPromptWithHistory,
} from './meeting-handlers';
import { buildMeetingMinutesSystem } from './meeting-prompts.js';

const agent: LoadedAgent = {
  id: 'agent-a',
  name: '甲',
  model: 'provider:model',
  rolePrompt: '负责分析。',
  promptProfile: 'balanced',
  temperature: 0.7,
  tools: [],
  toolMode: 'selected',
  skills: [],
  workspace: 'data/x',
  sandboxLevel: 'relaxed',
};
const session = createMeetingSession({
  nodeId: 'meeting-1',
  meetingLabel: '评审会',
  chairAgentId: 'chair',
  participants: [{ nodeId: 'a', agentId: 'agent-a', label: '分析员' }],
  topic: '评审方案',
});
const labels = ['分析员'];

function assertNoLegacyXml(prompt: string): void {
  assert.doesNotMatch(prompt, /<action|<answer|<think|<result/);
}

const opening = buildOpeningPromptNoHistory(agent.name, agent.rolePrompt, '分析员', session, labels);
assert.match(opening, /100-250 字直入正题做开场发言/);
assert.match(opening, /亮明你的岗位视角/);
assertNoLegacyXml(opening);

const openingWithHistory = buildOpeningPromptWithHistory(
  agent.name,
  agent.rolePrompt,
  '分析员',
  session,
  labels,
  [{ role: 'assistant', content: '已有进展' }],
);
assert.match(openingWithHistory, /100-250 字直入正题做开场发言/);
assert.match(openingWithHistory, /关键进展/);
assertNoLegacyXml(openingWithHistory);
for (const prompt of [opening, openingWithHistory]) {
  assert.match(prompt, /没有任何工具/);
  assert.doesNotMatch(prompt, /拥有真实的工具|框架导航|五工区|4torm 身份边界与工区坐标|平等的协作者/);
}

const textPrompt = buildMeetingAgentPrompt(
  agent,
  [...labels, '执行员'],
  session,
  [],
  'data/workspace',
  '分析员',
  '评审会',
  'data',
  [{ label: '执行员', role: '执行' }],
  false,
);
assert.match(textPrompt, /### contact/);
assert.match(textPrompt, /target: string \[必填\]/);
assert.match(textPrompt, /最终自然语言回答会被公开/);
assert.match(textPrompt, /工具调用与结果也会进入公共会议记录/);
assert.doesNotMatch(textPrompt, /工具调用过程不会展示/);
assert.match(textPrompt, /第 1\/2 位/);
assert.match(textPrompt, /分析员 → 执行员/);
assert.match(textPrompt, /默认只发言、不动手/);
assert.match(textPrompt, /会议纪律（流水线卡点评审会）/);
assert.match(textPrompt, /只讲增量，服务下游交接/);
assert.match(textPrompt, /未经人类明确要求，绝不擅自发起/);
for (const source of [/\[人类\]/, /\[代办方/, /\[系统信息\]/]) assert.match(textPrompt, source);
assert.doesNotMatch(textPrompt, /框架导航|能力扩展|平等的协作者/);
assertNoLegacyXml(textPrompt);

const nativePrompt = buildMeetingAgentPrompt(
  agent,
  labels,
  session,
  [],
  'data/workspace',
  '分析员',
  '评审会',
  'data',
  [{ label: '执行员', role: '执行' }],
  true,
);
assert.doesNotMatch(nativePrompt, /"type":"tool_call"/);
assert.doesNotMatch(nativePrompt, /框架导航|能力扩展|可用工具/);
assertNoLegacyXml(nativePrompt);

const noToolNativePrompt = buildMeetingAgentPrompt(
  agent,
  labels,
  session,
  [],
  'data/workspace',
  '分析员',
  '评审会',
  'data',
  [],
  true,
);
assert.match(noToolNativePrompt, /没有任何工具/);
assert.doesNotMatch(noToolNativePrompt, /框架导航|联络节点|轻查资料佐证观点/);

const chair = buildMeetingChairSystem(agent, session).content;
const minutes = buildMeetingMinutesSystem(agent, session).content;
for (const prompt of [chair, minutes]) {
  assert.match(prompt, /没有任何工具/);
  assert.doesNotMatch(prompt, /拥有真实的工具|框架导航|平等的协作者/);
}
assert.match(chair, /负责分析/);
assert.match(chair, /真共识、真正没谈拢的 1-2 个关键分歧/);
assert.match(chair, /漏掉的下游风险/);
assert.match(chair, /下一轮可直接抛进公屏的追问/);
assert.match(chair, /亮明排序与理由/);
assert.match(chair, /4torm 的「信风 · 会议会长私聊」场景/);
assert.match(textPrompt, /4torm 的「信风 · 工作流会议讨论」场景/);
for (const heading of ['一、已拍板的共识与结论', '二、关键分歧与最终取舍', '三、交接给下游的明确输入与约束']) {
  assert.ok(minutes.includes(`**${heading}**`));
}
assert.match(minutes, /不得把提议或沉默当成共识/);
assert.doesNotMatch(minutes, /五工区|4torm 身份边界与工区坐标/);

console.log('meeting prompts ok');
