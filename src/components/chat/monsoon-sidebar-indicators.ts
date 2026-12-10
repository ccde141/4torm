import type { CollaborationProbeItem } from '../../api/collaboration';
import type { ChatSession } from '../../store/chat';
import type { Agent } from '../../types';
import { agentIndicatorState, sessionIndicatorState, type MonsoonIndicatorState } from './monsoon-indicator-state';
import { mergeSessionSummary } from './session-list-state';
import { readSessionModel } from './session-model-choice';

interface SidebarActivity {
  agents: Agent[];
  providerIds?: ReadonlySet<string>;
  sessionsByAgent: ReadonlyMap<string, ChatSession[]>;
  runsBySession: ReadonlyMap<string, CollaborationProbeItem>;
  liveRunIds: ReadonlyMap<string, string | undefined>;
  selectedAgentId?: string;
  visibleSessions: ChatSession[];
  activeSessionId: string | null;
  activeModel: string;
  waitingAskRunId?: string;
}

export function projectMonsoonIndicators(activity: SidebarActivity) {
  const agentIndicators = new Map<string, MonsoonIndicatorState>();
  const sessionIndicators = new Map<string, MonsoonIndicatorState>();
  const modelUnavailable = (key: string) => activity.providerIds && !activity.providerIds.has(key.split(':', 1)[0]);
  let visibleSessions = activity.visibleSessions;

  for (const agent of activity.agents) {
    const summaries = new Map(activity.sessionsByAgent.get(agent.id)?.map(row => [row.id, row]));
    if (agent.id === activity.selectedAgentId) {
      visibleSessions = activity.visibleSessions.map(row => {
        const polled = summaries.get(row.id);
        const current = polled ? mergeSessionSummary(polled, row, activity.liveRunIds.has(row.id)) : row;
        summaries.set(row.id, current);
        return current;
      });
    }

    const states: MonsoonIndicatorState[] = [];
    for (const row of summaries.values()) {
      const active = row.id === activity.activeSessionId && row.agentId === activity.selectedAgentId;
      const model = (active && activity.activeModel) || readSessionModel(row.id, row.model, agent.model);
      const run = activity.runsBySession.get(row.id);
      const state = sessionIndicatorState({
        run: run?.agentId === agent.id ? run : undefined,
        lastReadAt: row.lastReadAt,
        unreadCount: row.unreadCount,
        sessionUpdatedAt: row.updatedAt,
        localRunning: activity.liveRunIds.has(row.id),
        localRunId: activity.liveRunIds.get(row.id),
        waitingAskRunId: active ? activity.waitingAskRunId : undefined,
        modelUnavailable: modelUnavailable(model),
      });
      sessionIndicators.set(row.id, state);
      states.push(state);
    }
    agentIndicators.set(agent.id, agentIndicatorState({
      states, busy: agent.busy, modelUnavailable: modelUnavailable(agent.model),
    }));
  }
  return { agentIndicators, sessionIndicators, visibleSessions };
}
