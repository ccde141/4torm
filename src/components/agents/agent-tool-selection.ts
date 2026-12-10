import type { ToolDef } from '../../store/tools.js';
import type { AgentConfig } from '../../types/index.js';
import { isDelegationManagedTool } from '../capabilities/tool-catalog-groups.js';

interface LocalTool extends Pick<ToolDef, 'source' | 'managedBy'> {
  name: string;
  executorType: string;
}

interface SkillItem {
  id: string;
}

export type ToolMode = 'all' | 'selected';
type ToolGrants = Pick<AgentConfig, 'tools' | 'toolMode'>;

const DEFAULT_SKILL_IDS = new Set(['browser']); // 新建 Agent 默认启用的技能；其余技能由人按需勾选，避免偶发问题

export function getInitialToolSelection<T extends LocalTool>(
  allTools: readonly T[],
  configuredNames: readonly string[],
  toolMode: ToolMode | undefined,
  isCreate: boolean,
): Set<string> {
  const legacyDefault = toolMode === undefined && configuredNames.length === 0;
  if (isCreate || toolMode === 'all' || legacyDefault) {
    const selected = allTools.filter(tool => isDelegationManagedTool(tool)
      ? !isCreate && configuredNames.includes(tool.name) : tool.executorType === 'builtin').map(tool => tool.name);
    return new Set([...selected, ...configuredNames.filter(name => name.startsWith('mcp:'))]);
  }
  return new Set(configuredNames);
}

export function toolGrantsForSave(saved: ToolGrants, draft: ReadonlySet<string> | null,
  defaultSelection?: ReadonlySet<string>): ToolGrants {
  const selected = draft ?? defaultSelection;
  return selected === undefined ? saved : { tools: [...selected], toolMode: 'selected' };
}

export function getDefaultSkillSelection<T extends SkillItem>(
  allSkills: readonly T[],
  configuredIds: readonly string[],
  isCreate: boolean,
): Set<string> {
  const selectedIds = isCreate
    ? allSkills
      .filter(skill => DEFAULT_SKILL_IDS.has(skill.id))
      .map(skill => skill.id)
    : configuredIds;
  return new Set(selectedIds);
}

export function getEffectiveLocalTools<T extends LocalTool>(
  allTools: readonly T[],
  selectedNames: ReadonlySet<string>,
): T[] {
  return allTools.filter(tool => selectedNames.has(tool.name));
}
