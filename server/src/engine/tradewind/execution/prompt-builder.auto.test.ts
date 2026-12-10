/**
 * 信封交接 system prompt 段单测 —— 用 tsx 跑：
 *   cd server && npx tsx src/engine/tradewind/execution/prompt-builder.auto.test.ts
 *
 * 验证正式信封在 native 和 text 协议下都需要显式交接，人类和联络轮独立答复。
 */

import assert from 'node:assert/strict';
import { buildTradewindSystemPrompt, type TradewindPromptParams } from './prompt-builder';
import { buildVirtualToolDefs } from './virtual-tools';

const base: TradewindPromptParams = {
  source: 'envelope',
  rolePrompt: '你是测试 Agent。',
  toolDefs: [{
    name: 'read_file',
    description: '读取文件',
    parameters: {
      type: 'object',
      properties: { filePath: { type: 'string', description: '文件路径' } },
      required: ['filePath'],
    },
  }],
  notes: [],
  nodeLabel: '甲节点',
  teamRoster: [{ label: '甲节点', role: 'x', isSelf: true }],
  workspace: 'data/x/workspace',
  workspaceAbs: '/abs/x/workspace',
  projectDir: '/abs',
  sandboxLevel: 'relaxed',
  allowDelegate: true,
  agentName: '测试员',
  executionId: 'exec1',
  nodeId: 'n1',
  workflowId: 'wf1',
  platform: 'linux',
  today: '2026-07-06',
  modelId: 'claude-x',
  native: true,
};

function run(name: string, fn: () => void) { fn(); console.log(`  ✓ ${name}`); }

console.log('信封交接 prompt 段');

run('native + autoMode=true → 含交接信封段（自动措辞）+ complete_task + 信封工具', () => {
  const p = buildTradewindSystemPrompt({ ...base, native: true, autoMode: true });
  assert.doesNotMatch(p, /框架导航|基础协作准则|平等的协作者|可用工具|读取文件/);
  assert.match(p, /上游正式信封是本工序的工单契约/);
  assert.match(p, /不越权替上下游包办或擅改流程分工/);
  assert.match(p, /本节点仍负责判断、核验与交付/);
  assert.match(p, /# 交接信封/);
  assert.match(p, /无人值守循环/);
  assert.match(p, /complete_task/);
  assert.match(p, /envelope_add/);
  assert.match(p, /必须显式调用 `complete_task` 才能交接/);
  assert.doesNotMatch(p, /本轮不持正式信封/);
});

run('native + 手动（autoMode 缺省）→ 也含交接信封段 + complete_task（手动措辞）', () => {
  const p = buildTradewindSystemPrompt({ ...base, native: true });
  assert.match(p, /# 交接信封/);
  assert.match(p, /complete_task/);
  assert.match(p, /必须显式调用 `complete_task` 才能交接/);
  assert.match(p, /\*\*运行方式\*\*：交互运行/);
  assert.match(p, /正式信封处理期间不能靠人类对话打断/);
});

run('严格依赖 text Agent 用 JSON 工具调用显式交接', () => {
  const p = buildTradewindSystemPrompt({ ...base, native: false });
  assert.doesNotMatch(p, /框架导航|基础协作准则/);
  assert.match(p, /# 交接信封/);
  assert.match(p, /### complete_task/);
  assert.match(p, /### envelope_add/);
  assert.match(p, /### envelope_list/);
  assert.match(p, /### envelope_remove/);
  assert.match(p, /"type":"tool_call"/);
  assert.match(p, /必须显式调用 `complete_task` 才能交接/);
  assert.doesNotMatch(p, /自动打包成信封/);
  assert.doesNotMatch(p, /<action|<answer|<think|<result/);
});

console.log('ok');

run('human/contact 轮不要求调用未开放的信封工具', () => {
  for (const native of [true, false]) for (const orchestration of ['strict', 'handoff'] as const) {
    for (const source of ['human', 'contact'] as const) {
      const prompt = buildTradewindSystemPrompt({ ...base, source, orchestration, native,
        teamRoster: [...base.teamRoster, { label: '乙', role: '执行', isSelf: false }] });
      assert.doesNotMatch(prompt, /当前你处于信封轮|complete_task|envelope_add|人类可随时/);
      assert.match(prompt, /本轮没有信封工具/);
      assert.match(prompt, source === 'human' ? /本轮由人类对话触发/ : /本轮由协作者联络触发/);
      assert.match(prompt, /问候就回应问候/);
      assert.doesNotMatch(prompt, /等待首封|等待下一封/);
    }
  }
});

run('节点会话仅用已知阶段说明正式信封进度', () => {
  const phrases = {
    'awaiting-first': /等待首封正式信封/,
    handling: /已有正式信封待处理/,
    paused: /正在暂停处理的正式信封/,
    'pending-delivery': /正式信封已封口，正在等待投递/,
    'awaiting-next': /已交接上一封信封，正在等待下一封/,
  } as const;
  for (const [phase, phrase] of Object.entries(phrases)) {
    const prompt = buildTradewindSystemPrompt({ ...base, source: 'human', actor: 'agent',
      envelopePhase: phase as keyof typeof phrases });
    assert.match(prompt, /本轮由其他 Agent 发来的节点对话触发/);
    assert.match(prompt, phrase);
    assert.doesNotMatch(prompt, /complete_task/);
  }
});

run('初始化的常驻提示词不预设已开启正式信封轮', () => {
  const prompt = buildTradewindSystemPrompt({ ...base, source: undefined });
  assert.doesNotMatch(prompt, /当前你处于信封轮|complete_task|envelope_add/);
});

run('原生和文本委托都以本工作流共享工作区解析相对路径', () => {
  for (const native of [true, false]) {
    const prompt = buildTradewindSystemPrompt({ ...base, native });
    assert.match(prompt, /工作流共享工作区: `\/abs\/x\/workspace`/);
    assert.match(prompt, /你和子 Agent 都使用当前工作流共享工作区。工作区内的文件可用相对路径/);
    assert.match(prompt, /绝对路径也须符合该策略/);
    assert.match(prompt, /绑定 Agent 配置的普通工具和技能/);
    assert.doesNotMatch(prompt, /相同的工具集|必须[^。\n]*绝对路径/);
  }
  const delegate = buildVirtualToolDefs({ allowDelegate: true, contactTargets: [] }).find(tool => tool.name === 'delegate');
  assert.ok(delegate);
  assert.match(JSON.stringify(delegate.parameters), /相对路径基于当前工作流共享工作区，绝对路径须符合文件权限/);
});

run('节点两种协议都提供后台控制，启动提示只出现在可后台工具上', () => {
  for (const native of [true, false]) {
    const withoutDetachable = buildTradewindSystemPrompt({ ...base, native });
    assert.doesNotMatch(withoutDetachable, /若运行超过约 3 秒/);
    assert.match(withoutDetachable, /用 wait_execution 等待，按任务预计剩余时间设置 timeoutMs，单次最多 30 秒/);

    const prompt = buildTradewindSystemPrompt({ ...base, native, toolDefs: [...base.toolDefs,
      { name: 'run_command', description: '运行命令', executionMode: 'detachable' }] });
    for (const name of ['inspect_execution', 'wait_execution', 'terminate_execution']) {
      assert.equal(withoutDetachable.includes(`### ${name}`), !native);
      assert.equal(prompt.includes(`### ${name}`), !native);
    }
    assert.equal(prompt.includes('若运行超过约 3 秒，工具会返回 executionId'), !native);
    if (!native) assert.match(prompt, /executionId: string \[必填\]/);
  }
});

run('节点档位只调整思考与表达，交接铁律适用于两种编排与调用协议', () => {
  for (const native of [true, false]) for (const orchestration of ['strict', 'handoff'] as const) {
    for (const promptProfile of ['rigorous', 'balanced', 'creative'] as const) {
      const prompt = buildTradewindSystemPrompt({ ...base, native, orchestration, promptProfile });
      assert.match(prompt, { rigorous: /零缺陷工序：严验上游来料与产物一致性/, balanced: /高效工序：主次分明/,
        creative: /高审美产出岗：用角色自身的审美视角与鲜活语感/ }[promptProfile]);
      assert.match(prompt, /## 流水线工序工作法（先验来料 → 成品落盘 → 信封交接）/);
      assert.match(prompt, /下游节点\*\*看不到你本节点的聊天与工具调用日志/);
      assert.match(prompt, /核心结论、产物文件路径、验证依据、关键取舍与未决风险/);
      assert.match(prompt, /严禁写“见上文分析”“已按要求改好”/);
      assert.match(prompt, /少量文件或局部推理直接自己动手更快更准/);
      assert.match(prompt, /4torm 的「信风 · 工作流固定节点」场景/);
      assert.equal(prompt.split('## 4torm 身份边界与工区坐标').length - 1, 1);
      assert.equal(prompt.startsWith(base.rolePrompt), promptProfile === 'creative');
      assert.doesNotMatch(prompt, /必须 delegate/);
      const rework = /① 具体不合格位置 \+ ② 失格原因 \+ ③ 改成什么样即可一次通过/;
      assert.equal(rework.test(prompt), orchestration === 'handoff');
    }
  }
});

run('节点只提示当前开放的联系与委托能力', () => {
  const prompt = buildTradewindSystemPrompt({ ...base, allowDelegate: false });
  assert.doesNotMatch(prompt, /按需使用 `delegate`|克制使用 `contact`/);
});
