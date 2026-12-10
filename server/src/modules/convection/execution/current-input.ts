import { estimateCurrentInput, resolveNativeMode } from '../../../engine/shared/llm-bridge.js';
import type { CurrentInputEstimate } from '../../../engine/shared/model-request-usage.js';
import type { ConvectionSessionData } from '../infrastructure/session-store.js';
import { loadRequiredAgent } from './round-agent-snapshot.js';
import { buildAgentMessages } from './participant-context.js';
import { buildConvectionChairMessages } from './request-context.js';

export interface ConvectionCurrentInput {
  publicCurrentInput?: CurrentInputEstimate;
  chairCurrentInput?: CurrentInputEstimate;
}

/** Rebuild only effective model input. No runner, request observation or tool execution. */
export async function readConvectionCurrentInput(
  dataDir: string, session: ConvectionSessionData,
): Promise<ConvectionCurrentInput> {
  const [publicInput, chair] = await Promise.all([
    estimateParticipants(dataDir, session),
    estimateChair(dataDir, session).catch(() => undefined),
  ]);
  return { ...(publicInput ? { publicCurrentInput: publicInput } : {}),
    ...(chair ? { chairCurrentInput: chair } : {}) };
}

async function estimateParticipants(dataDir: string, session: ConvectionSessionData) {
  const loaded = await Promise.allSettled(session.participantAgentIds.map(id => loadRequiredAgent(dataDir, id)));
  const agents = new Map(loaded.flatMap(result =>
    result.status === 'fulfilled' ? [[result.value.id, result.value] as const] : []));
  const estimates = await Promise.allSettled([...agents.values()].map(async agent => {
    const native = await resolveNativeMode(dataDir, agent.model)
      .then(decision => decision.native, () => false);
    const built = await buildAgentMessages(dataDir, session, agent, native, agents);
    return estimateCurrentInput({ dataDir, fullModelKey: agent.model,
      messages: built.messages, options: { temperature: agent.temperature },
      ...(native ? { tools: built.toolDefs } : {}) });
  }));
  return estimates.reduce<CurrentInputEstimate | undefined>((largest, result) =>
    result.status === 'fulfilled' && (!largest || result.value.tokens > largest.tokens)
      ? result.value : largest, undefined);
}

async function estimateChair(dataDir: string, session: ConvectionSessionData) {
  const agent = await loadRequiredAgent(dataDir, session.chairAgentId);
  return estimateCurrentInput({ dataDir, fullModelKey: agent.model,
    messages: buildConvectionChairMessages(session, agent),
    options: { temperature: agent.temperature } });
}
