/**
 * 信风 Agent Prompt 构建器
 *
 * 与对流 prompt-builder 的差异：
 * - 注入 Note 内容（编译期静态注入，来自 note 边）
 * - 注入工作流身份（让 Agent 知道自己在多 Agent 协作系统中工作）
 * - 信封内容不再走 prompt，改为 user message 注入（agent.ts 流程）
 *
 * 信风独立副本，可自主演进。
 */

import type { ToolDef } from '../../shared/tool-defs-loader';
import { buildSandboxSection, type SandboxLevel } from '../../shared/sandbox-prompt';
import { buildTextToolProtocol } from '../../shared/text-tool-prompt';
import { nodeRecallToolDefs } from './node-recall.js';
import type { AgentPromptProfile } from '../../../shared/agent-prompt-profile.js';
import { buildTradewindNodeMeta, buildTradewindNodeRole } from './meta-profiles.js';
import type { HandoffRoute } from '../foundation/handoff-target.js';
import { buildConditionalHandoffPrompt, ENVELOPE_CONTENT_GUIDANCE } from './handoff-prompt.js';
import { withTradewindBackgroundTools } from './background-tools.js';
import { buildEnvelopeToolDefs, buildVirtualToolDefs } from './virtual-tools.js';
import type { MessageSource, NodeEnvelopePhase } from './node-runner.js';

// ── 类型 ──────────────────────────────────────────────────────────

export interface TradewindPromptParams {
  source?: MessageSource;
  actor?: 'human' | 'agent' | 'system';
  envelopePhase?: NodeEnvelopePhase;
  orchestration?: 'strict' | 'handoff';
  handoffRoutes?: readonly HandoffRoute[];
  /** Agent 角色提示词 */
  rolePrompt: string;
  promptProfile?: AgentPromptProfile;
  /** 工具定义列表 */
  toolDefs: ToolDef[];
  /** Note 内容（来自 note 边，多条拼合） */
  notes: string[];
  /** 节点显示名（在工作流中的身份标签） */
  nodeLabel: string;
  /** 团队名册：label + role 列表（含自身） */
  teamRoster: Array<{ label: string; role: string; isSelf: boolean }>;
  /** 当前工作流公共目录。 */
  workspace: string;
  /** 工作区绝对路径（用于沙箱段展示） */
  workspaceAbs: string;
  /** 项目根绝对路径 */
  projectDir: string;
  /** 沙箱级别 */
  sandboxLevel: SandboxLevel;
  /** 是否允许 delegate（sub-agent 委托） */
  allowDelegate: boolean;
  // ── 环境信息（引擎自动注入） ──
  /** Agent 实体名称（如"牛顿"、"费曼"） */
  agentName: string;
  /** 执行批次 ID */
  executionId: string;
  /** 节点 ID */
  nodeId: string;
  /** 工作流 ID */
  workflowId: string;
  /** 运行平台 */
  platform: string;
  /** 今日日期 */
  today: string;
  /** 模型标识（如 claude-sonnet-4-20250514） */
  modelId: string;
  /** 模型族（预留扩展） */
  modelFamily?: 'claude' | 'gpt' | 'gemini' | 'other';
  /** 是否走原生工具调用模式（true 时使用精简协议段，不教标签格式） */
  native?: boolean;
  /** 是否无人值守运行。工具能力由当前轮次决定。 */
  autoMode?: boolean;
  /**
   * 下游感知：本节点 complete_task 封口后，信封自动交给的下游节点 label 列表。
   * 注入 prompt 让 agent 明白"我有自动交接路径、下游是谁"，避免误用 contact 前向甩锅。
   * 缺少下游信息时不推断流程是否结束。
   */
  downstreamLabels?: string[];
}

/** 构建信风 Agent 的完整 system prompt */
export function buildTradewindSystemPrompt(params: TradewindPromptParams): string {
  const sections: string[] = [];
  const envelopeRound = params.source === 'envelope';
  const role = buildTradewindNodeRole(params.rolePrompt, params.promptProfile);
  if (params.promptProfile === 'creative') sections.push(role);

  // §0 环境信息（引擎自动注入，agent 无需理解但工具调用时可参考）
  sections.push([
    `<env>`,
    `  模型: ${params.modelId}`,
    `  平台: ${params.platform}`,
    `  日期: ${params.today}`,
    `  工作流: ${params.workflowId}`,
    `  执行批次: ${params.executionId}`,
    `  节点: ${params.nodeId}`,
    `  工作区: ${params.workspaceAbs}`,
    `  项目根: ${params.projectDir}`,
    `</env>`,
  ].join('\n'));

  const contactTargets = params.teamRoster.filter(member => !member.isSelf).map(member => member.label);
  const teamRosterBlock = params.teamRoster.map(member =>
    `${member.label}（${member.role}${member.isSelf ? '，你' : ''}）`).join('、') || '（没有其他岗位）';
  sections.push(`# 信风工作流节点 · 「${params.nodeLabel}」（${params.agentName}）

你是信风流水线中的固定岗位「${params.nodeLabel}」。
- **编排模式**：${params.orchestration === 'handoff' ? '条件交接（单信封流转）' : '严格依赖（DAG 流水线）'}｜**运行方式**：${params.autoMode ? '无人值守循环' : '交互运行'}
- **上下游名册**：${teamRosterBlock}`);
  if (params.promptProfile !== 'creative') sections.push(`## 你的岗位设定\n${role}`);
  sections.push(buildTradewindNodeMeta(), buildNodeDiscipline(params.allowDelegate, contactTargets.length > 0, envelopeRound));

  if (params.orchestration !== 'handoff') {
    sections.push('严格依赖按配置等待所需输入，正式信封处理期间不能靠人类对话打断。');
  }

  // §4 Note 行为约束（如果有）
  if (params.notes.length > 0) {
    const noteBlock = params.notes.map((n, i) => `[约束 ${i + 1}] ${n}`).join('\n\n');
    sections.push(`# 行为约束\n\n${noteBlock}`);
  }

  // §5 输出协议 + 工具列表（native / text 分支）
  if (params.native) {
    sections.push('需要实际操作时，使用本次请求提供的原生工具。操作结果以工具回执为准。');
  } else {
    const tools = params.toolDefs.filter(tool => tool.name !== 'delegate' && tool.name !== 'contact');
    sections.push(buildTextToolProtocol([
      ...withTradewindBackgroundTools(tools),
      ...buildVirtualToolDefs({ allowDelegate: params.allowDelegate, contactTargets }),
      ...nodeRecallToolDefs(),
      ...(envelopeRound ? buildEnvelopeToolDefs(params.orchestration === 'handoff' ? params.handoffRoutes ?? [] : undefined) : []),
    ]));
  }
  if (params.allowDelegate) sections.push(buildDelegateSection());
  sections.push(`## 后台执行\n\n工具返回本节点的 executionId 表示执行已启动。依赖该结果时，用 wait_execution 等待，按任务预计剩余时间设置 timeoutMs，单次最多 30 秒。等待返回后检查执行状态，再继续或交付。只看状态或结果时用 inspect_execution，确需取消时用 terminate_execution。沿用原句柄，避免重复启动或另开命令轮询。`);

  // §5.5 轮次目的与交付约定
  if (envelopeRound && params.orchestration === 'handoff') sections.push(buildConditionalHandoffPrompt(params.handoffRoutes ?? [], !!params.native));
  else if (envelopeRound) sections.push(buildEnvelopeHandoffSection(params.downstreamLabels ?? []));
  else if (params.source) sections.push(buildConversationRoundSection(params));

  // §5.6 长期记忆只用于查阅历史参考。
  sections.push(buildMemorySection());

  // §6 「基地 + 沙箱」段
  sections.push(buildSandboxSection({
    workspaceAbs: params.workspaceAbs,
    projectDir: params.projectDir,
    sandboxLevel: params.sandboxLevel,
    workspaceLabel: '工作流共享工作区',
  }));

  return sections.join('\n\n---\n\n');
}

function buildNodeDiscipline(allowDelegate: boolean, allowContact: boolean, envelopeRound: boolean): string {
  return [
    '## 流水线工序工作法（先验来料 → 成品落盘 → 信封交接）',
    envelopeRound
      ? '1. **先验来料，守岗不越权**：上游正式信封是本工序的工单契约。开工前先核对上游信封里的结论、约束与共享工作区里的真实文件是否齐备一致；发现缺料、矛盾或坏假设时显式记录在信封里，不静默掩盖，也不越权替上下游包办或擅改流程分工。'
      : '1. **先验来料，守岗不越权**：本轮没有需要验收的正式信封。发现来料、已知约束或共享工作区里的资料有缺口，在本轮回复中如实说明，不越权替上下游包办或擅改流程分工。',
    allowDelegate ? '2. **按需使用 `delegate`（若已开放）**：少量文件或局部推理直接自己动手更快更准；仅当需要大批量阅读多模块代码/文档、避免庞大原始输出挤爆本节点上下文时，才派子 Agent 收集再由你综合把关。' : '',
    allowContact ? '3. **克制使用 `contact`（若有名册）**：只用于向其他节点索取完成本职必需的信息或协助；切勿反向 `contact` 正在联络你的节点（会死锁）'
      + (envelopeRound ? '，更不要用 `contact` 替代正常的 `complete_task` 下游交接。' : '。') : '',
    '4. **区分轮次性质**：',
    envelopeRound
      ? '   - **信封轮**：见下方交接信封约定，必须通过 `complete_task` 正式封口交接。'
      : '   - **非信封轮（人类对话 / 同事联络）**：自然答复当前消息，说明已知进展即可；本轮不持正式信封，不承诺未发生的投递。',
  ].filter(Boolean).join('\n') + '\n\n岗位、信封约定和实际工具权限优先于角色表达。';
}

const ENVELOPE_PHASE_GUIDANCE: Record<NodeEnvelopePhase, string> = {
  'awaiting-first': '本节点正在等待首封正式信封。若对方补充了和岗位有关的信息，可确认收到，等首封信封到达后结合对话处理。',
  handling: '本节点已有正式信封待处理。若收到与该封信有关的补充，可确认收到，在处理该封信时参考本次对话。',
  paused: '本节点有一封正在暂停处理的正式信封。若收到与它有关的补充，可确认收到，恢复后再结合对话处理。',
  'pending-delivery': '本节点的正式信封已封口，正在等待投递。对方的新要求可以用于后续工作，不能承诺现在修改已封口的信封。',
  'awaiting-next': '本节点已交接上一封信封，正在等待下一封。若收到与后续工作有关的补充，可确认收到，等下一封到达后结合对话处理。',
};

function buildConversationRoundSection(params: TradewindPromptParams): string {
  const counterpart = params.source === 'contact' ? '协作者联络'
    : params.actor === 'agent' ? '其他 Agent 发来的节点对话'
    : params.actor === 'system' ? '系统发来的节点对话' : '人类对话';
  return [
    '# 当前轮次',
    `本轮由${counterpart}触发。友好地回应对方当前的消息：问候就回应问候，询问就直接答复，补充要求就确认理解。`,
    '本轮没有信封工具，也不承担下游交接。只在对方询问进展或补充与工作有关的信息时，说明相关的已知信封状态。不要猜测到达时间或承诺未发生的交付。',
    ...(params.envelopePhase ? [`本轮开始时的交接状态：${ENVELOPE_PHASE_GUIDANCE[params.envelopePhase]}`] : []),
  ].join('\n\n');
}

// ── 长期记忆段 ────────────────────────────────────────────────────

function buildMemorySection(): string {
  return `# 查阅长期记忆

需要核对既有经验时，可用 recall_search 查找长期记忆或工作记录。用 useCurrentInput: true 按本轮对话或上游信封正文匹配，或填写 query 查询具体内容，再用 recall_read 核对正文和来源。记忆只读，历史结果仅供参考，按当前岗位与本轮信息执行。

本次节点交流中的补充留在对话里。正式信封轮的交付要点整理在本轮信封中。`;
}

// ── 信封交接说明段 ────────────────────────────────────────────────

function buildEnvelopeHandoffSection(downstreamLabels: string[]): string {
  const downstreamLine = downstreamLabels.length
    ? `\n\n**你的自动下游**：${downstreamLabels.join('、')}。封口后由工作流负责投递。`
    : '';

  return `${ENVELOPE_CONTENT_GUIDANCE}

**当前你处于信封轮**，这一轮由上游正式信封触发。${downstreamLine}
工作受阻时，记录已有结论和受阻原因，仅在达到本节点交接要求时封口。`;
}

// ── 工具协议构建 ──────────────────────────────────────────────────

function buildDelegateSection(): string {
  return `## delegate 委托

子 Agent 在独立对话上下文中执行子任务，使用绑定 Agent 配置的普通工具和技能，完成后向你汇报。它看不到你的对话历史，请在 context 中写清必要背景和涉及的文件。

- 你和子 Agent 都使用当前工作流共享工作区。工作区内的文件可用相对路径。
- 子 Agent 继承你的文件工具沙箱策略，绝对路径也须符合该策略。框架控制面仍禁止通过普通文件工具直接改写。

原始输出由子 Agent 提炼成摘要，本节点仍负责判断、核验与交付。`;
}
