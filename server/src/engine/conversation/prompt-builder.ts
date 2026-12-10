/**
 * 普通会话 system prompt 构建器
 *
 * 构建顺序（由外到内，由大到小）：
 *   1. 元认知（meta.md）— 我是什么，我运行在什么平台
 *   2. 空间 + 权限（sandbox）— 我在哪里操作
 *   3. 角色定义（rolePrompt）— 我扮演谁
 *   4. 基线固件（baseline.md）— 我怎么干活
 *   5. 协议段（native / text）— 我有什么工具
 *   7. ask 说明
 *   8. 长期记忆（条目化召回 + 记忆自觉引导）
 */

import type { ToolDef } from '../shared/tool-defs-loader';
import type { MonsoonCollaborationMode } from '../../shared/monsoon-collaboration.js';
import type { AgentPromptProfile } from '../../shared/agent-prompt-profile.js';
import { buildSandboxSection, type SandboxLevel } from '../shared/sandbox-prompt';
import { buildSelfManagementSection, buildTextToolProtocol } from '../shared/prompt';
import { buildTaskBoardSection, readTaskboard, taskboardFile } from '../shared/taskboard';
import { buildAgentMeta } from '../shared/meta-prompt.js';
import { SEASON_META } from './meta-profile.js';
import { buildMainAgentPrompt } from './main-prompt.js';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';
import path from 'node:path';

export interface PromptBuildOpts {
  /** 仅交互主入口启用，其他共享调用方保留既有行为。 */
  mainAgent?: boolean;
  collaborationMode?: MonsoonCollaborationMode;
  promptProfile?: AgentPromptProfile;
  rolePrompt: string;
  toolDefs: ToolDef[];
  /** 工作区相对路径（项目根相对，如 "data/agents/{id}/.workspace/"） */
  workspace: string;
  /** 工作区绝对路径（用于沙箱段展示） */
  workspaceAbs: string;
  /** 项目根绝对路径 */
  projectDir: string;
  /** 沙箱级别 */
  sandboxLevel: SandboxLevel;
  skillIds: string[];
  dataDir: string;
  agentId: string;
  /** 会话 ID：用于读取本会话的任务板并注入当前进度 */
  sessionId?: string;
  /** 用户消息内容（用于判断是否触发记忆注入） */
  userMessage?: string;
  /**
   * 原生工具调用模式：使用 provider 的结构化工具通道，
   * 工具的调用格式由 provider 处理，prompt 只保留工具的语义指导。
   */
  native?: boolean;
  /** 当前入口是否允许挂起等待人类回答。默认开启。 */
  allowAsk?: boolean;
  /** 当前功能区的身份段；缺省为季风。 */
  surfaceMeta?: string;
  /** 调用方提供完整的场景规则，只复用沙箱、工具协议和已有记忆召回。 */
  surfaceGuidanceOnly?: boolean;
  /** The supplied tool list is the complete execution permission set. */
  providedToolsOnly?: boolean;
}

function buildSelfDispatchSection(allowAsk: boolean): string {
  const rules: string[] = [];
  if (allowAsk) rules.push('- 目标模糊、信息不足、需要人类判断 → 使用 ask');
  if (!rules.length) return '';
  return `### 自我调度\n\n你不需要独自承担所有事情：\n\n${rules.join('\n')}`;
}

/**
 * 记忆自觉引导（积极触发版）。
 * 文本/native 都注入：native 已有 memory_* 的 schema，此段承载"何时该主动记"。
 * 工具执行由引擎侧拦截（execMemoryTool），自动补时间戳与来源，agent 无需关心。
 */
function buildMemoryAwarenessSection(): string {
  return `## 你的长期记忆

你有跨会话、跨任务的长期记忆，可通过记忆工具查询，也可能作为历史参考随当前发言附带。

### 积极记录（用 memory_manage）
记录已确认且对未来有复用价值的信息，优先维护已有条目：
- 用户表达偏好、习惯、约定，或纠正了你的做法 → category=feedback
- 用户说"记住/以后/务必/别再/我们约定"这类跨会话指令 → 应保存到记忆，已有条目则更新
- 你踩坑并找到规避法 → category=pitfall
- 确认了可复用的事实（项目约定、文件路径、接口、数据位置）→ category=fact
- 值得回访的外部资源 → category=reference

### 防噪音（唯一约束）
保存或修改前先 recall_search(kind=memory) 查同主题或旧版本，再 recall_read(id) 核对正文和 updated。已有条目用 memory_manage(action=update) 合并或修正，没有合适条目才用 action=create；暂时不用用 action=archive，恢复用 action=restore，确认过时或合并后可用 action=delete。除create外携带原memory:ID和expectedUpdated，冲突后重新读取。

### 工具
- recall_search — 搜索或分页浏览记忆与工作记录
- recall_read — 读取正文、来源与更新版本
- memory_manage — 创建、修改、归档、恢复或删除精选记忆

回想起的记忆仅作历史参考，优先响应人类当前需求；只有人类当前明确要求按旧计划继续时，才将相应计划作为执行依据。`;
}

/** 原生模式的精简协议段 */
function buildNativeProtocol(): string {
  return `## 工作方式

你可以调用工具来完成任务。需要时直接发起工具调用，系统会执行并把结果返回给你，你据此继续或给出最终回答。

- 需要外部信息或执行操作（读写文件、运行命令、查询等）时，调用对应工具
- 串行依赖（需要前一步结果才能进行下一步）请分多轮调用，不要一次性堆叠
- 工具结果返回后，继续下一步或直接给出最终回答
- 全部完成后，用自然语言给出完整的最终回答即可（无需任何特殊标签）
- 不确定时优先用工具确认，不要凭假设行动`;
}

/** 构建完整 system prompt */
export async function buildConversationSystemPrompt(opts: PromptBuildOpts): Promise<string> {
  if (opts.mainAgent && opts.sessionId && !opts.surfaceMeta) return buildMainAgentPrompt(opts);
  const parts: string[] = [];
  const allowAsk = opts.allowAsk !== false;
  const surfaceMeta = opts.surfaceMeta ?? SEASON_META;
  const role = opts.rolePrompt.trim();
  const roleFirst = opts.surfaceGuidanceOnly && opts.promptProfile === 'creative';
  if (roleFirst && role) parts.push(role);

  // 1. 共同元认知 + 当前功能区身份
  parts.push(opts.surfaceGuidanceOnly ? surfaceMeta : buildAgentMeta(surfaceMeta));

  // 2. 空间 + 权限：我在哪里操作
  parts.push(buildSandboxSection({
    workspaceAbs: opts.workspaceAbs,
    projectDir: opts.projectDir,
    sandboxLevel: opts.sandboxLevel,
    workspaceLabel: '你的工作区（专属）',
  }));

  // 3. 角色定义：我扮演谁
  if (!roleFirst && role) parts.push(role);

  // 4. 基线固件：我怎么干活
  if (!opts.surfaceGuidanceOnly) {
    const baselinePath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'baseline.md');
    try {
      const baseline = await fs.readFile(baselinePath, 'utf-8');
      if (baseline.trim()) parts.push(baseline.trim());
    } catch { /* baseline.md 不存在时跳过 */ }
  }

  const dispatchSection = buildSelfDispatchSection(allowAsk);
  if (dispatchSection) parts.push(dispatchSection);

  // 5. 协议段：我有什么工具（原生模式精简 / 文本模式完整）
  if (opts.native) {
    parts.push(buildNativeProtocol());
  } else if (opts.toolDefs.length > 0) {
    parts.push(buildTextToolProtocol(opts.toolDefs));
  }

  // 7. ask 说明
  if (allowAsk) parts.push(buildAskSection());

  // 8. 能力扩展（查看 / 创建工具、技能、MCP）— 与对流/气旋/信风共用 shared 单一来源
  if (!opts.providedToolsOnly && !opts.surfaceGuidanceOnly) parts.push(buildSelfManagementSection({
    allowToolRegistration: Boolean(opts.sessionId),
    native: opts.native,
  }));

  if (opts.providedToolsOnly || opts.surfaceGuidanceOnly) return parts.join('\n\n');

  // 9.5 记忆自觉引导（积极触发：宁可多记，靠 memory_list 去重防噪音）
  parts.push(buildMemoryAwarenessSection());

  // 10. 任务板虚拟工具：始终描述用法（与 ask 同级）；已有板子时附当前状态（放最后，最贴近用户轮次）
  if (opts.sessionId) {
    const board = readTaskboard(taskboardFile(opts.dataDir, opts.agentId, opts.sessionId));
    parts.push(`## 任务板\n\n${buildTaskBoardSection(board, opts.native)}`);
  }

  return parts.join('\n\n');
}

/** ask 虚拟工具说明（向人类提问） */
function buildAskSection(): string {
  return `

### ask
  描述: 向用户提出问题，等待回复后继续。适用于需要用户确认方向、选择方案、或补充关键信息时。
  参数:
    question: string [必填] — 简短一句问句（≤30 字），不要写成解释段落
    options: string [可选] — JSON 数组，2-4 个互斥短语（每项 ≤10 字），如 '["方案A","方案B","方案C"]'

  规则：
  - 仅在信息不足、存在歧义、或需要用户决策时使用。已能推断的事不要问。
  - 每次只问一个问题，不要在一轮中多次调用 ask。
  - options 要互斥、覆盖合理范围、文字精炼。用户也可自由输入选项外的答案。

  正确示例：
  {"type":"tool_call","name":"ask","arguments":{"question":"遇到了什么类型的问题？","options":"[\\"代码报错\\",\\"界面异常\\",\\"功能不符预期\\"]"}}

  错误示例（question 写成段落、options 过多且重叠）：
  {"type":"tool_call","name":"ask","arguments":{"question":"能具体说说发生了什么吗？比如出现了什么错误提示、哪个功能异常、或者在哪一步卡住了？尽量描述一下你看到的现象，我好帮你排查。","options":"[\\"代码报错或运行异常\\",\\"文件/数据丢失或损坏\\",\\"界面显示不正常\\",\\"操作没有达到预期效果\\",\\"系统或环境出现问题\\",\\"其他问题\\"]"}}

  对比要点：
  - question 是一句问句，不是一段引导语
  - options 互斥、≤4 项、每项简短，"其他"由前端自由输入框承载，不必显式列出
  - **格式铁律**：ask 只能通过 JSON tool_call 信封调用，调用信封外不能包含其他文字。

## 何时应主动使用 ask

你不是被动的执行者——当发现推进方向不明确时，应该主动向用户提问而非凭假设行动。

以下场景应优先使用 ask：
- **bug 分析有多个可能根因**：列出 2-4 个假设让用户确认现象，而非逐个猜测验证
- **技术选型存在权衡**：先了解用户的约束（性能/团队熟悉度/生态/工期），再推荐方案
- **需求描述模糊**：确认范围和边界，而非按最大化理解去实现
- **方案有不可逆后果**：如数据库迁移、架构重构、依赖更换，先确认用户接受的风险等级
- **多步推演需要中间确认**：如选型推演，每一步收窄方向后确认再继续

不应使用 ask 的场景：
- 你已经有足够信息做出判断
- 问题答案可以通过工具调用获得（先查再问）
- 问题过于琐碎（如文件命名风格），直接按最佳实践做`;
}
