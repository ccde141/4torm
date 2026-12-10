/**
 * 季风虚拟工具 schema —— 原生工具调用模式专用
 *
 * 背景：ask 等会话级能力不在 tools/registry.json，
 * 是 session-runner 的 toolCaller 按工具名拦截执行的「虚拟工具」。
 *
 * 文本模式：虚拟工具与普通工具共用 JSON 调用信封。
 * 原生模式：模型只能看见 tools 参数里的工具，因此必须把这些虚拟工具也作为 ToolDef
 *           注入 tools 参数，模型才能在原生通道调用它们。执行端拦截逻辑不变。
 *
 * 季风专属（信风/对流虚拟工具集不同：信风有 contact 无 ask），符合引擎隔离。
 */

import type { ToolDef } from '../shared/tool-defs-loader';
import { buildRegisterToolDef } from '../shared/tool-registration.js';
import type { AgentPromptProfile } from '../../shared/agent-prompt-profile.js';

export function isToolVisibleForPromptProfile(name: string, profile?: AgentPromptProfile): boolean {
  return profile !== 'creative' || (name !== 'review_changes' && name !== 'register_tool');
}

export function shouldAttachToolCaller(
  visibleToolDefs: readonly ToolDef[],
  hasIntercept: boolean,
): boolean {
  return visibleToolDefs.length > 0 || hasIntercept;
}

/**
 * 构建季风原生模式的虚拟工具定义。
 */
export function buildVirtualToolDefs(
  allowToolRegistration = false,
  capabilities: {
    allowAsk?: boolean;
    allowFrameworkStatus?: boolean;
    promptProfile?: AgentPromptProfile;
  } = {},
): ToolDef[] {
  const creative = capabilities.promptProfile === 'creative';
  const defs: ToolDef[] = [
    {
      name: 'ask',
      description: '向用户提出问题并等待回复后继续。仅在信息不足、存在歧义、或需要用户决策时使用；已能推断的事不要问。每次只问一个问题。',
      parameters: {
        type: 'object',
        properties: {
          question: { type: 'string', description: '简短一句问句（≤30字），不要写成解释段落' },
          options: { type: 'string', description: "可选。JSON 数组字符串，2-4个互斥短语（每项≤10字），如 '[\"方案A\",\"方案B\"]'。用户也可自由输入选项外答案。" },
        },
        required: ['question'],
      },
    },
    {
      name: 'task_board',
      description: '维护本会话的任务板（用户可见的结构化进度清单）。多步骤任务先写出拆解，每当开始或完成一项就整块覆盖更新，让用户实时看到进度。单步问答不必建板。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'set=整体覆盖写入 / get=读取当前板子 / clear=清空' },
          expectedRevision: { type: 'integer', description: '（set/clear 时）当前任务板 revision；空板首次创建传 0。版本冲突时先 get 再合并' },
          goal: { type: 'string', description: '（set 时）本会话总目标，一句话' },
          tasks: { type: 'array', description: '（set 时）完整任务列表，覆盖式写入，须含所有任务的最新状态。每项为对象 { title, status: todo|doing|done|blocked, note? }' },
        },
        required: ['action'],
      },
    },
    {
      name: 'review_changes',
      description: '复查本轮已完成的全部文件改动：按文件汇总 unified diff（含增删统计）。在多文件编辑后、交付或自我 code review 前调用，一次性结构化回看自己改了什么。无参数。',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  ];

  if (capabilities.allowFrameworkStatus) {
    defs.push({
      name: 'framework_status',
      description: creative ? '读取当前可见的协作运行状态与记录。' : '读取 4torm 中心路由的统一只读快照：季风、对流、气旋、信风、潮汐的真实运行状态。可调用能力以本轮工具定义和能力路由卡为准；启动持续工作后核对状态，或继续旧任务前判断是否已有执行时使用。',
      parameters: { type: 'object', properties: {}, required: [] },
    });
    defs.push({
      name: 'framework_guide',
      description: '查阅 4torm 公开使用手册或功能区能力指南。问 4torm 用法、界面入口与机制时，传 query 按关键词查公开手册，或传 doc（与可选 section）精读小节——无需功能区执行权限；查某功能区协作规则传 capability；查本轮获准操作与参数传 view="tools" 或 action。读取指南不会启动任务或开启权限。',
      parameters: {
        type: 'object',
        properties: {
          capability: { type: 'string', description: creative ? '当前能力卡片中的标识，例如 team、delegation'
            : '功能区或本会话能力标识，例如 convection、tradewind、cyclone、tide、team、delegation' },
          view: { type: 'string', enum: ['guide', 'tools', 'manual'], description: 'guide 读取功能区指南；tools 查询当前获准操作；manual 检索或读取公开手册。' },
          action: { type: 'string', description: '三级单项操作名；未填view时自动使用tools，只展开该项获准操作的字段。' },
          query: { type: 'string', description: 'view=manual 时的检索关键词，用于搜索本版公开使用手册的对应小节。' },
          doc: { type: 'string', description: 'view=manual 时要读取的公开文档路径，例如 modes/tradewind.md 或 extend/skills.md。' },
          section: { type: 'string', description: '配合 doc 精读指定小节标题；省略时返回该文档概述与小节目录。' },
          lang: { type: 'string', enum: ['zh', 'en'], description: '可选，指定检索中文或英文手册；默认按 query 语言自动选择。' },
        },
        required: [],
      },
    });
  }

  if (allowToolRegistration) defs.push(buildRegisterToolDef());

  return defs.filter(def => (def.name !== 'ask' || capabilities.allowAsk !== false)
    && isToolVisibleForPromptProfile(def.name, capabilities.promptProfile));
}
