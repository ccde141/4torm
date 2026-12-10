import { MAIN_TEAM, MAIN_CAPABILITY_GUIDANCE as guidance } from './main-guidance.js';
import { renderMainToolDefinitions } from './main-tool-defs.js';
import type { ToolDef } from '../shared/tool-defs-loader.js';
import type { FrameworkCapabilityDescriptor } from '../../shared/framework-capability.js';
import { frameworkCapabilityToolName } from '../../shared/framework-capability.js';

export interface MainCapability extends FrameworkCapabilityDescriptor {
  tools: string[];
}

/** 能力选择、正文注入与工具可见性共用同一份登记。 */
export const MAIN_CAPABILITIES: MainCapability[] = [
  {
    id: 'delegation',
    title: '功能区委托',
    tools: ['start_delegation', 'instruct_delegation', 'inspect_delegation', 'list_delegations', 'wait_delegation',
      'pause_delegation', 'resume_delegation', 'accept_delegation', 'read_delegation_receipt',
      'prepare_delegation_artifact', 'handoff_delegation'],
    route: '按授权交办功能区检查、配置或组织工作，沿委托跟进并核验交付。接收区的执行另需授权。',
    guidance: guidance.delegation,
  },
  {
    id: 'coordination',
    title: '协作总览',
    tools: ['framework_status', 'framework_guide', 'inspect_operation', 'wait_operation',
      'find_operation_records', 'read_operation_record'],
    route: '需要判断已有工作、等待执行变化，或按时间与 ID 找回历史运行记录。',
    guidance: guidance.coordination,
    examples: [{ scenario: '接续上一轮已有运行句柄的工作',
      actions: ['framework_status', 'inspect_operation', 'wait_operation'],
      confirmation: '按返回的运行 ID 确认状态；等待超时不等于任务失败。' }],
  },
  {
    id: 'ask',
    title: '向人类询问',
    tools: ['ask'],
    route: '需要暂停执行，等待人类作出关键选择或提供无法自行取得的信息。',
    guidance: guidance.ask,
    examples: [{ scenario: '两种方案影响目标且人类尚未取舍', actions: ['ask'],
      confirmation: '给出必要背景与选择，收到答复后再做依赖该选择的操作。' }],
  },
  {
    id: 'background',
    title: '后台执行',
    tools: ['inspect_execution', 'wait_execution', 'terminate_execution'],
    route: '耗时操作无需立即返回，且等待期间仍有其他工作可以推进。',
    guidance: guidance.background,
    examples: [{ scenario: '已有后台执行 ID，而后续步骤依赖其结果',
      actions: ['inspect_execution', 'wait_execution'],
      confirmation: '以真实终态和输出决定下一步，不把启动回执当作完成。' }],
  },
  {
    id: 'team',
    title: 'Agent 团队',
    tools: ['team_start', 'team_create', 'team_dispatch', 'team_read', 'team_wait', 'team_ack', 'team_review', 'team_dismiss', 'team_message', 'team_stop'],
    route: '适用于本会话内独立开展的调查、实现或复核。',
    guidance: MAIN_TEAM,
    examples: [{ scenario: '成员已完成调查，主线需要核验并继续派工',
      actions: ['team_read', 'team_review', 'team_ack', 'team_dispatch'],
      confirmation: '先核对证据、记录判断并确认已处理；仍需工作时向原成员补充具体任务。' }],
  },
  {
    id: 'board',
    title: '任务板',
    tools: ['task_board'],
    route: '需要持续记录多个阶段与依赖，使后续接续能够看见真实进展。',
    guidance: guidance.board,
    detail: 'taskboard-state',
    examples: [{ scenario: '任务分成调查、实现、验证三步，需要跨轮接续', actions: ['task_board'],
      confirmation: '先读取当前 revision，再写入实际进度；更新任务板不会启动执行。' }],
  },
  {
    id: 'memory',
    title: '长期记忆',
    tools: ['recall_search', 'recall_read', 'memory_manage'],
    route: '已验证的信息跨会话仍有价值，例如稳定偏好、项目约定和失败原因。',
    guidance: guidance.memory,
    examples: [{ scenario: '确认了一条跨会话仍适用的项目约定',
      actions: ['recall_search', 'recall_read', 'memory_manage'],
      confirmation: '先查重再写入明确事实，不把临时进度当长期记忆。' }],
  },
  {
    id: 'skill',
    title: '技能',
    tools: ['use_skill'],
    route: '任务匹配时先用 use_skill 加载已启用技能的具体方法；技能可与协作形态组合。',
    guidance: '',
    examples: [{ scenario: '已启用技能与当前任务匹配', actions: ['use_skill'],
      confirmation: '先读取技能具体方法，再按其适用范围开展工作。' }],
  },
];

function capabilityRoute(capability: MainCapability): string {
  if (capability.id === 'team') {
    if (capability.tools.includes('team_start')) return `${capability.route} 用 \`team_start\` 创建成员并派工。`;
    if (capability.tools.includes('team_dispatch')) return '有成员 ID 时，用 `team_dispatch` 继续派工。';
    if (capability.tools.includes('team_create')) return '用 `team_create` 先建立成员。';
    if (capability.tools.includes('team_read')) return '用 `team_read` 查看已有成员与回报。';
    return '按本轮开放的 Agent 团队工具跟进已有成员。';
  }
  if (capability.id === 'delegation' && !capability.tools.includes('start_delegation')) {
    return '按本轮开放的工具跟进、交接和验收已有委托。';
  }
  return capability.route;
}

export function renderCapabilityRouter(capabilities: MainCapability[]): string {
  if (!capabilities.length) return '';
  const hasGuide = capabilities.some(capability => capability.tools.includes('framework_guide'));
  const cards = capabilities.map(capability =>
    `- \`${capability.id}\` · **${capability.title}**：${capabilityRoute(capability)}`).join('\n');
  const collaborationGuides = capabilities.filter(capability => capability.id === 'team' || capability.id === 'delegation')
    .map(capability => `\`${capability.id}\``).join('、');
  const guideHint = hasGuide
    ? `用 \`framework_guide\` 按能力 ID 查看细则${collaborationGuides ? `，可查阅的协作主题包括 ${collaborationGuides}` : ''}。用 view="tools" 列出已开放操作，再用 action 查看字段。回答 4torm 用法或界面入口问题时，直接传 query 检索公开手册，或传 doc 与 section 精读小节。`
    : '';
  return [
    '## 选择可用能力',
    cards, guideHint,
  ].filter(Boolean).join('\n\n');
}

export function activeMainCapabilities(defs: readonly ToolDef[]): MainCapability[] {
  const names = new Set(defs.map(definition => definition.name));
  const local = MAIN_CAPABILITIES.map(capability => ({
    ...capability, tools: capability.tools.filter(name => names.has(name)),
  })).filter(capability => capability.tools.length > 0);
  const dynamic = new Map<string, MainCapability>();
  for (const definition of defs) {
    const descriptor = definition.frameworkCapability;
    if (!descriptor) continue;
    const existing = dynamic.get(descriptor.id);
    if (existing && !sameDescriptor(existing, descriptor)) {
      throw new Error('FRAMEWORK_CAPABILITY_DESCRIPTOR_CONFLICT');
    }
    if (existing) existing.tools.push(definition.name);
    else dynamic.set(descriptor.id, { ...structuredClone(descriptor), tools: [definition.name] });
  }
  const localIds = new Set(local.map(capability => capability.id));
  if ([...dynamic.keys()].some(id => localIds.has(id))) {
    throw new Error('FRAMEWORK_CAPABILITY_DESCRIPTOR_CONFLICT');
  }
  return [...local, ...dynamic.values()];
}

export function renderMainCapabilityGuide(
  capabilityId: string,
  defs: readonly ToolDef[],
  taskboard: unknown,
  action?: string,
  options: { view?: 'guide' | 'tools'; catalog?: readonly ToolDef[] } = {},
): string {
  const active = activeMainCapabilities(defs);
  const enabled = active
    .find(candidate => candidate.id === capabilityId);
  const view = options.view ?? (action ? 'tools' : 'guide');
  if (view === 'guide') {
    if (action) throw new Error('FRAMEWORK_GUIDE_INPUT_INVALID');
    const capability = activeMainCapabilities(options.catalog ?? [])
      .find(candidate => candidate.id === capabilityId) ?? enabled
      ?? MAIN_CAPABILITIES.find(candidate => candidate.id === capabilityId);
    if (!capability) throw new Error('FRAMEWORK_GUIDE_NOT_FOUND');
    return [capability.guidance, renderCapabilityExamples(capability),
      '准备实际操作时，使用 framework_guide 并填写相同 capability、view="tools"，查看当前开放的操作；再填写 action 读取对应字段。']
      .filter(Boolean).join('\n\n');
  }
  if (!enabled) throw new Error('FRAMEWORK_GUIDE_UNAVAILABLE');
  const tools = defs.filter(definition => enabled.tools.includes(definition.name));
  if (action && !tools.some(tool => tool.name === action)) {
    throw new Error('FRAMEWORK_GUIDE_ACTION_UNAVAILABLE');
  }
  const extra = enabled.detail === 'taskboard-state'
    ? `set/clear 使用当前 expectedRevision；冲突后先 get 再合并。当前任务板：\n${JSON.stringify(taskboard)}`
    : '';
  const definitions = tools.some(tool => tool.frameworkCapability)
    ? renderCapabilityActions(enabled.id, tools, action)
    : renderMainToolDefinitions(action ? tools.filter(tool => tool.name === action) : tools);
  return [extra, definitions].filter(Boolean).join('\n\n');
}

function renderCapabilityExamples(capability: FrameworkCapabilityDescriptor): string {
  const examples = (capability.examples ?? []).filter(example =>
    example.actions.length > 0)
    .slice(0, 2);
  if (!examples.length) return '';
  const lines = examples.map(example =>
    `- 场景：${example.scenario}。操作：${example.actions.map(action => `\`${action}\``).join(' → ')}。确认：${example.confirmation}`);
  return `### 使用示例\n${lines.join('\n')}`;
}

function renderCapabilityActions(
  capabilityId: string, tools: readonly ToolDef[], action?: string,
): string {
  const gateway = frameworkCapabilityToolName(capabilityId);
  if (!action) {
    const entries = tools.map(tool => `- \`${tool.name}\`：${tool.description}`);
    return `通过 \`${gateway}\` 调用本能力。先选择 action；需要字段时再调用 \`framework_guide\` 并传入 capability 与 action。\n${entries.join('\n')}`;
  }
  const selected = action ? tools.filter(tool => tool.name === action) : tools;
  const actions = selected.map(tool => `#### action: ${tool.name}\n${tool.description}\ninput JSON Schema：\n${JSON.stringify(tool.parameters ?? {})}`);
  return `通过 \`${gateway}\` 调用本能力。将 \`action\` 设为下列操作名，将对应参数对象放入 \`input\`；只能使用当前指南列出的 action。\n\n${actions.join('\n\n')}`;
}

function sameDescriptor(
  left: FrameworkCapabilityDescriptor,
  right: FrameworkCapabilityDescriptor,
): boolean {
  return left.id === right.id && left.title === right.title
    && left.route === right.route && left.guidance === right.guidance
    && left.detail === right.detail && left.actionGuide === right.actionGuide
    && JSON.stringify(left.examples ?? []) === JSON.stringify(right.examples ?? []);
}
