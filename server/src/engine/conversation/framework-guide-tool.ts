import { readTaskboard, taskboardFile } from '../shared/taskboard.js';
import { readPublicManualSection, searchPublicManual } from '../shared/public-manual.js';
import type { ToolDef } from '../shared/tool-defs-loader.js';
import { MAIN_CAPABILITIES, renderMainCapabilityGuide } from './main-capabilities.js';
import { MAIN_CYCLONE_OBSERVATION_GUIDANCE, MAIN_TRADEWIND_OBSERVATION_GUIDANCE } from './main-guidance.js';
import { readAgentCollaborationCatalog, readAgentCollaborationGuideCatalog } from '../collaboration/agent-gateway.js';

interface GuideToolInput {
  mainAgent: boolean;
  dataDir: string;
  docsRoot?: string;
  agentId: string;
  sessionId?: string;
  args: Record<string, string>;
  toolDefs: readonly ToolDef[];
  /** Public feature metadata only; never used to authorize tools. */
  guideCatalog?: readonly ToolDef[];
  withheldFeatures?: readonly string[];
  observationOnlyFeatures?: readonly string[];
}

export interface GuideToolResult {
  result: string;
  ok: boolean;
}

type GuideRequest =
  | { view: 'manual'; query: string; doc: string; section?: string; lang?: 'zh' | 'en' }
  | { view: 'guide' | 'tools'; capability: string };

function parseGuideRequest(args: GuideToolInput['args']): GuideRequest {
  const { capability, action } = args;
  const query = args.query?.trim() ?? '';
  const doc = args.doc?.trim() ?? '';
  const section = args.section?.trim();
  const lang = args.lang?.trim() || undefined;
  const view = args.view ?? (action ? 'tools' : query || doc ? 'manual' : 'guide');
  if (view === 'manual') {
    if (capability || action || Boolean(query) === Boolean(doc) || (section && !doc)
      || (lang !== undefined && lang !== 'zh' && lang !== 'en')) {
      throw new Error('FRAMEWORK_GUIDE_INPUT_INVALID');
    }
    return { view, query, doc, section, lang };
  }
  if ((view !== 'guide' && view !== 'tools') || !capability?.trim() || (view === 'guide' && action)
    || query || doc || section || lang) throw new Error('FRAMEWORK_GUIDE_INPUT_INVALID');
  return { view, capability };
}

export async function executeLiveFrameworkGuideTool(input: GuideToolInput & {
  collaborationRole?: 'monsoon';
  signal: AbortSignal;
}): Promise<GuideToolResult> {
  if (!input.mainAgent || !input.sessionId || !input.collaborationRole) return executeFrameworkGuideTool(input);
  try {
    if (parseGuideRequest(input.args).view === 'manual') return executeFrameworkGuideTool(input);
    const { catalog, withheldFeatures, observationOnlyFeatures } = await readAgentCollaborationGuideCatalog({
      agentId: input.agentId, sessionId: input.sessionId, signal: input.signal, role: input.collaborationRole,
    });
    const guideCatalog = catalog.map(tool => ({ ...tool, parameters: tool.parameters as ToolDef['parameters'] }));
    return executeFrameworkGuideTool({ ...input, guideCatalog, withheldFeatures, observationOnlyFeatures });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { result: `能力指南读取失败：${reason}`, ok: false };
  }
}

export function executeFrameworkGuideTool(input: GuideToolInput): GuideToolResult {
  if (!input.mainAgent || !input.sessionId) {
    return { result: '能力指南读取失败：当前入口未开放框架指南。', ok: false };
  }
  try {
    const request = parseGuideRequest(input.args);
    if (request.view === 'manual') {
      const { doc, section, query, lang } = request;
      return doc
        ? readPublicManualSection({ doc, section, lang, docsRoot: input.docsRoot })
        : searchPublicManual({ query, lang, docsRoot: input.docsRoot });
    }
    const { capability, view } = request;
    if (input.withheldFeatures?.includes(capability)) {
      const result = `当前功能区的检查与配置由统筹接手。若已开放 start_delegation 且 feature 支持 ${capability}，交付目标、约束和验收要求。后续用原委托句柄追加指令、等待回报和核验结果。需要实际执行时，由获相应权限的入口接手。`;
      return { result, ok: view === 'guide' };
    }
    const observationOnly = input.observationOnlyFeatures?.includes(capability) ?? false;
    if (view === 'guide' && observationOnly && capability === 'cyclone') {
      return { result: MAIN_CYCLONE_OBSERVATION_GUIDANCE, ok: true };
    }
    if (view === 'guide' && observationOnly && capability === 'tradewind') {
      return { result: MAIN_TRADEWIND_OBSERVATION_GUIDANCE, ok: true };
    }
    const toolDefs = observationOnly ? currentObservationTools(input, capability) : input.toolDefs;
    const known = MAIN_CAPABILITIES.some(entry => entry.id === capability)
      || toolDefs.some(tool => tool.frameworkCapability?.id === capability);
    const catalog = view === 'guide'
      ? input.guideCatalog ?? (known ? [] : readAgentCollaborationCatalog()) : [];
    const board = capability === 'board' && view === 'tools'
      ? readTaskboard(taskboardFile(input.dataDir, input.agentId, input.sessionId))
      : null;
    return {
      result: renderMainCapabilityGuide(capability, toolDefs, board, input.args.action,
        { view, catalog }),
      ok: true,
    };
  } catch (error) {
    return {
      result: (error as Error).message === 'FRAMEWORK_GUIDE_UNAVAILABLE'
        ? '操作定义读取失败：该能力当前未开放，请人类开启后再使用。'
        : (error as Error).message === 'FRAMEWORK_GUIDE_NOT_FOUND'
          ? '能力指南读取失败：未找到该功能区，请使用常驻介绍中的 capability 标识。'
          : `能力指南读取失败：${(error as Error).message}`,
      ok: false,
    };
  }
}

function currentObservationTools(input: GuideToolInput, capability: string): readonly ToolDef[] {
  const activeNames = new Set(input.toolDefs.filter(tool => tool.frameworkCapability?.id === capability).map(tool => tool.name));
  return input.guideCatalog?.filter(tool => tool.frameworkCapability?.id === capability && activeNames.has(tool.name))
    .map(tool => capability === 'tradewind' ? publicMeetingOnly(tool) : tool) ?? [];
}

function publicMeetingOnly(tool: ToolDef): ToolDef {
  const { parameters } = tool;
  if (tool.name !== 'read_workflow_meeting' || !parameters?.properties?.scope) return tool;
  // The season gateway already admits only public scope. Project the same range in the guide.
  return { ...tool, description: '限量读取信风会议的公开讨论和当前轮次。', parameters: {
    ...parameters, properties: { ...parameters.properties,
      scope: { enum: ['public'], description: '季风仅可读取公开发言。' } },
  } };
}
