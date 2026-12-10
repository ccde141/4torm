import path from 'node:path';
import { buildConversationSystemPrompt } from '../../../engine/conversation/prompt-builder.js';
import { loadSessionToolSets } from '../../../engine/conversation/session-tool-assembly.js';
import type { SessionRunnerOpts } from '../../../engine/conversation/session-runner.js';
import type { LoadedAgent } from '../../../engine/shared/agent-loader.js';
import { resolveNativeMode } from '../../../engine/shared/llm-bridge.js';
import { SELF_LOOP_INSTRUCTION } from '../domain/self-loop.js';
import { buildTideMeta } from '../domain/meta.js';
import type { TideCompactionContextBuilder } from '../application/session-compaction.js';

/** Manual compaction uses the same automation role/tool context as scheduled execution. */
export const buildTideCompactionContext: TideCompactionContextBuilder = async input => {
  if (!input.agent) return { messages: [{ role: 'system', content: input.session.systemPrompt }] };
  const built = await buildTideInputContext(input.dataDir, input.agent, input.session.id, {
    userMessage: input.task.prompt ?? '', selfLoop: input.task.selfLoop, signal: input.signal,
  });
  return { messages: [{ role: 'system', content: built.systemPrompt }], tools: built.tools,
    historyToolTransport: built.opts.native ? 'native' : 'text' };
};

/** Build the same static input for execution and read-only context estimates. */
export async function buildTideInputContext(dataDir: string, agent: LoadedAgent, sessionId: string,
  input: { userMessage: string; selfLoop?: boolean; signal?: AbortSignal }) {
  const native = (await resolveNativeMode(dataDir, agent.model)).native;
  const opts: SessionRunnerOpts = {
    dataDir, agentId: agent.id, model: agent.model, temperature: agent.temperature,
    toolMediaScope: { feature: 'tide', target: { agentId: agent.id, sessionId } },
    executionOwner: { scope: 'conversation', ownerId: `tide:${agent.id}:${sessionId}` },
    memoryOrigin: { source: 'tide', sessionId },
    toolNames: agent.tools, toolMode: agent.toolMode, skillIds: agent.skills,
    workspace: agent.workspace, sandboxLevel: agent.sandboxLevel,
    native, allowAsk: false, signal: input.signal,
  };
  const tools = await loadSessionToolSets(opts);
  const projectDir = path.resolve(dataDir, '..');
  const rolePrompt = input.selfLoop ? agent.rolePrompt + SELF_LOOP_INSTRUCTION : agent.rolePrompt;
  const systemPrompt = await buildConversationSystemPrompt({
    rolePrompt: agent.rolePrompt, promptProfile: agent.promptProfile, toolDefs: tools.guide, workspace: opts.workspace,
    workspaceAbs: path.resolve(projectDir, agent.workspace), projectDir,
    sandboxLevel: agent.sandboxLevel, skillIds: opts.skillIds, dataDir, agentId: agent.id,
    userMessage: input.userMessage, native, allowAsk: false,
    surfaceMeta: buildTideMeta(agent.promptProfile, input.selfLoop), surfaceGuidanceOnly: true,
  });
  return { opts, systemPrompt, rolePrompt, tools: native ? tools.runtime : undefined };
}
