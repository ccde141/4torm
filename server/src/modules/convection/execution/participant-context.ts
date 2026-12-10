import path from 'node:path';
import type { LoadedAgent } from '../../../engine/shared/agent-loader.js';
import { buildCompactFrameworkAwareness } from '../../../engine/shared/framework-awareness.js';
import { buildTextToolProtocol } from '../../../engine/shared/prompt.js';
import { buildSandboxSection } from '../../../engine/shared/sandbox-prompt.js';
import { loadAgentToolDefs, type ToolDef } from '../../../engine/shared/tool-defs-loader.js';
import type { ContextMessage } from '../../../engine/shared/types.js';
import type { ConvectionMessage, ConvectionSessionData } from '../infrastructure/session-store.js';
import { CONVECTION_MEMORY_GUIDANCE, withConvectionMemoryTools } from './convection-memory.js';
import { buildConvectionParticipantRole, PARTICIPANT_DISCIPLINE } from './prompt-profiles.js';
import { convectionContext, publicConvectionSpeech } from './compaction-context.js';
import { convectionSkillIds, convectionTools } from './tool-policy.js';
import type { RoundAgentSnapshot } from './round-agent-snapshot.js';

export function buildConvectionToolSections(toolDefs: ToolDef[], native: boolean): string[] {
  if (toolDefs.length === 0) return [];
  return [native
    ? '需要工具时使用本轮的原生工具通道，最终发言使用自然语言。'
    : buildTextToolProtocol(toolDefs)];
}

export async function buildAgentMessages(
  dataDir: string,
  session: ConvectionSessionData,
  agent: LoadedAgent,
  native: boolean,
  agents?: RoundAgentSnapshot,
): Promise<{ messages: ContextMessage[]; agent: LoadedAgent; toolDefs: ToolDef[] }> {
  const toolDefs = withConvectionMemoryTools(convectionTools(
    await loadAgentToolDefs(dataDir, agent.tools, convectionSkillIds(agent.skills), agent.toolMode),
  ));
  const parts = promptParts(dataDir, session, agent, toolDefs, native, agents);
  return { messages: [
    { role: 'system', content: parts.join('\n\n') },
    ...convectionContext(session.publicMessages, agent.id),
  ], agent, toolDefs };
}

function promptParts(
  dataDir: string,
  session: ConvectionSessionData,
  agent: LoadedAgent,
  toolDefs: ToolDef[],
  native: boolean,
  agents?: RoundAgentSnapshot,
): string[] {
  const workspace = path.resolve(dataDir, 'convection', 'sessions', session.id, 'workspace');
  const role = buildConvectionParticipantRole(agent.rolePrompt, agent.promptProfile);
  const roleFirst = agent.promptProfile === 'creative';
  const parts = [roleFirst ? role : '', scenePrompt(agent, session, agents),
    roleFirst ? '' : `## 你的角色与视角\n${role}`,
    buildCompactFrameworkAwareness('对流 · 多 Agent 圆桌讨论'),
    PARTICIPANT_DISCIPLINE,
    buildSandboxSection({
    workspaceAbs: workspace, projectDir: path.resolve(dataDir, '..'),
    sandboxLevel: agent.sandboxLevel, workspaceLabel: '对流会话工作区',
  }), CONVECTION_MEMORY_GUIDANCE, ...buildConvectionToolSections(toolDefs, native)];
  return parts.filter(Boolean);
}

function isPublishedAgentSpeech(message: ConvectionMessage): boolean {
  // Old agent records may have only the speaker name. Compaction markers can carry an agentId.
  return !message.compactionId && (Boolean(message.agentId) || (message.speaker !== '人类' && message.speaker !== '系统'))
    && Boolean(publicConvectionSpeech(message)?.trim());
}

function scenePrompt(agent: LoadedAgent, session: ConvectionSessionData, agents?: RoundAgentSnapshot): string {
  const { topic, runPlan, publicMessages, publicDisplayHistory } = session;
  const hasDiscussion = publicMessages.some(isPublishedAgentSpeech) || publicDisplayHistory?.some(isPublishedAgentSpeech);
  const multipleRounds = runPlan && runPlan.totalRounds > 1;
  const instruction = multipleRounds
    ? `人类本次安排连续讨论 ${runPlan.totalRounds} 轮，当前是本次连跑的第 ${runPlan.roundIndex}/${runPlan.totalRounds} 轮（仅表示本次连跑进度，未重置上方历史，请直接承接前文继续推进）。`
    : hasDiscussion
      ? '本会议已有前序讨论记录，这是人类新发起的一轮讨论，请直接承接上方脉络继续推进。'
      : '本场会议首次开场发言。';
  const roundSteps = runPlan?.steps.filter(step => step.roundIndex === runPlan.roundIndex);
  const seats = roundSteps?.map(step => step.agentId) ?? session.participantAgentIds;
  const position = seats.indexOf(agent.id);
  const earlierSeatSpoke = roundSteps?.slice(0, position).some(step => step.state === 'completed');
  const names = seats.map(id => id === agent.id ? agent.name : agents?.get(id)?.name
    ?? publicMessages.find(message => message.agentId === id && isPublishedAgentSpeech(message))?.speaker
    ?? id);
  const positionGuidance = !hasDiscussion
    ? '还没有正式发表的成员观点。直接提出要讨论的核心问题和判断标准。'
    : position > 0 && earlierSeatSpoke !== false
      ? '作为后续席位，点名回应实际发表的观点，拆解实质分歧或盲区，给出新的依据、反例或改进建议，省略客套复读。'
      : '承接已有讨论，提出这轮要推进的核心问题和判断标准。';
  return [`# 对流会议 · 参会席位「${agent.name}」\n\n你是「${agent.name}」，正在参加一场多人圆桌讨论并在公共频道依次发言。\n\n## 会议现场\n- **议题**：${topic}`,
    names.length && `- **同桌顺位**：${names.join(' → ')}${position >= 0 ? `（你是本轮第 ${position + 1}/${seats.length} 位）` : ''}`,
    `- **当前进度**：${instruction}`,
    position >= 0 && positionGuidance,
    multipleRounds && runPlan.roundIndex === runPlan.totalRounds
      && '本轮是本次连跑的收口轮，主动收敛成可拍板选项，交代取舍与待验证条件。',
  ].filter(Boolean).join('\n');
}
