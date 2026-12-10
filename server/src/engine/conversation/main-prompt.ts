import type { PromptBuildOpts } from './prompt-builder.js';
import { buildSandboxSection } from '../shared/sandbox-prompt.js';
import { buildTextToolProtocol, buildSelfManagementSection } from '../shared/prompt.js';
import { buildCompactFrameworkAwareness } from '../shared/framework-awareness.js';
import { buildFrameworkNavigationSection } from '../shared/framework-navigation.js';
import { buildMemoryToolDefs, recallMemory } from '../shared/agent-memory.js';
import { loadMemoryRecallSettings } from '../shared/memory-recall/index.js';
import { buildBackgroundExecutionToolDefs } from '../shared/background-execution-tools.js';
import { buildVirtualToolDefs, isToolVisibleForPromptProfile } from './virtual-tools.js';
import { withMainToolGuidance } from './main-tool-defs.js';
import { MAIN_PROFILE_STANCE, MAIN_COMPLETION,
  MAIN_ADVANCED_CAPABILITIES, MAIN_COLLABORATION_SEMANTICS, MAIN_COLLABORATION_PREFERENCES,
  MAIN_CREATIVE_COLLABORATION, MAIN_TEAM_RESIDENT, MAIN_DELEGATION_RESIDENT, MAIN_WORKSPACE_ACCESS_GUIDANCE,
  MAIN_CAPABILITY_GUIDANCE as guidance } from './main-guidance.js';
import { MAIN_CAPABILITIES, activeMainCapabilities, renderCapabilityRouter } from './main-capabilities.js';
import type { ToolDef } from '../shared/tool-defs-loader.js';
import { DEFAULT_MONSOON_COLLABORATION_MODE } from '../../shared/monsoon-collaboration.js';
import { DEFAULT_AGENT_PROMPT_PROFILE } from '../../shared/agent-prompt-profile.js';

const TOOL_PROTOCOL_START = '<!-- 4torm:text-tools -->';
const TOOL_PROTOCOL_END = '<!-- /4torm:text-tools -->';
const TOOL_PROTOCOL_OPENING = `${TOOL_PROTOCOL_START}\n${buildTextToolProtocol([])}`;

export function replaceMainTextToolDirectory(prompt: string, toolDefs: ToolDef[]): string {
  const start = prompt.indexOf(TOOL_PROTOCOL_OPENING);
  const end = prompt.indexOf(TOOL_PROTOCOL_END, start + TOOL_PROTOCOL_OPENING.length);
  const directory = buildTextToolProtocol(toolDefs);
  return start >= 0 && end > start
    ? `${prompt.slice(0, start)}以下工具目录适用于本次模型请求。\n\n${directory}${prompt.slice(end + TOOL_PROTOCOL_END.length)}`
    : `${prompt}\n\n以下工具目录适用于本次模型请求。\n\n${directory}`;
}

function frameworkDefinitions(opts: PromptBuildOpts): ToolDef[] {
  return withMainToolGuidance([
    ...buildVirtualToolDefs(!!opts.sessionId,
      { allowAsk: opts.allowAsk, allowFrameworkStatus: !!opts.sessionId, promptProfile: opts.promptProfile }),
    ...(opts.sessionId ? buildBackgroundExecutionToolDefs() : []),
    ...buildMemoryToolDefs(),
  ]);
}

function capabilitySections(opts: PromptBuildOpts, defs: ToolDef[]): string[] {
  const active = activeMainCapabilities(defs).filter(capability =>
    capability.id !== 'skill' || opts.skillIds.length > 0);
  const parts = [renderCapabilityRouter(active)];
  if (opts.promptProfile === 'creative') return parts;
  const complete = (id: string) => {
    const tools = active.find(capability => capability.id === id)?.tools;
    const expected = MAIN_CAPABILITIES.find(capability => capability.id === id)?.tools.length;
    return tools !== undefined && tools.length === expected;
  };
  if (opts.collaborationMode === 'subagents' && complete('team')) parts.push(MAIN_TEAM_RESIDENT);
  if (opts.collaborationMode === 'cross-area'
    && active.some(capability => capability.id === 'delegation' && capability.tools.includes('start_delegation'))) {
    parts.push(MAIN_DELEGATION_RESIDENT);
  }
  for (const id of ['ask', 'background', 'board', 'memory', 'coordination'] as const) {
    if (complete(id)) parts.push(guidance[id]);
  }
  return parts;
}

/** 仅季风主会话使用；历史与提供商适配仍由原调用链处理。 */
export async function buildMainAgentPrompt(opts: PromptBuildOpts): Promise<string> {
  const profile = opts.promptProfile ?? DEFAULT_AGENT_PROMPT_PROFILE;
  const mode = opts.collaborationMode ?? DEFAULT_MONSOON_COLLABORATION_MODE;
  const defs = (opts.providedToolsOnly ? opts.toolDefs : [...new Map(
    [...opts.toolDefs, ...frameworkDefinitions(opts)].map(def => [def.name, def]),
  ).values()]).filter(def => isToolVisibleForPromptProfile(def.name, profile));
  const protocol = opts.native
    ? '使用本次运行提供的原生工具通道调用工具，依据结果继续工作；无需调用时直接自然语言回应。'
    : `${TOOL_PROTOCOL_START}\n${buildTextToolProtocol(defs)}\n${TOOL_PROTOCOL_END}`;
  const sandbox = buildSandboxSection({
    workspaceAbs: opts.workspaceAbs, projectDir: opts.projectDir,
    sandboxLevel: opts.sandboxLevel, workspaceLabel: '当前工作空间',
  });
  const rolePrompt = opts.rolePrompt.trim();
  const role = rolePrompt && `## 角色设定\n\n${rolePrompt}`;
  const parts = profile === 'creative'
    ? [MAIN_PROFILE_STANCE.creative(rolePrompt), sandbox]
    : [MAIN_PROFILE_STANCE[profile], sandbox];
  if (profile === 'balanced') parts.push(role);
  parts.push(MAIN_COLLABORATION_SEMANTICS[profile]);
  parts.push(profile === 'creative'
    ? buildCompactFrameworkAwareness('季风 · 主对话与总控台')
    : MAIN_ADVANCED_CAPABILITIES);
  parts.push(MAIN_WORKSPACE_ACCESS_GUIDANCE);
  if (profile === 'rigorous') parts.push(buildFrameworkNavigationSection());
  const preference = profile === 'creative' ? MAIN_CREATIVE_COLLABORATION[mode]
    : `## 协作偏好\n\n${MAIN_COLLABORATION_PREFERENCES[mode]}`;
  parts.push(preference, ...capabilitySections(opts, defs), protocol);
  // 保持现有召回失败不阻断会话的行为。
  try {
    const recall = await loadMemoryRecallSettings(opts.dataDir);
    const explicitRecallChoice = recall.enabled !== undefined || recall.level1Enabled !== undefined || recall.level2Enabled !== undefined;
    const memory = explicitRecallChoice ? '' : await recallMemory(opts.dataDir, opts.agentId, opts.userMessage);
    if (memory) parts.push(memory);
  } catch { /* 与原构建器相同的召回降级 */ }
  if (profile !== 'creative') parts.push(MAIN_COMPLETION);
  if (profile === 'rigorous') {
    parts.push(buildSelfManagementSection({
      allowToolRegistration: defs.some(def => def.name === 'register_tool'), includeNavigation: false,
    }), role);
  }
  if (profile === 'balanced') {
    parts.push('回答 4torm 用法优先用 framework_guide（传 query 或 doc/section）查阅公开手册。要求代办再核对获准操作，问现状查真实运行状态。仅在扩展开发或排错时读取文件：需要查文档或扩展工具时按 `docs/` 读取相关指南，确需实现细节时再查源码。');
  }
  if (profile === 'balanced' && defs.some(def => def.name === 'review_changes')) parts.push(guidance.review);
  return parts.filter(Boolean).join('\n\n');
}
