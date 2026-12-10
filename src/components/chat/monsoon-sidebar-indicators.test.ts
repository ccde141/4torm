import assert from 'node:assert/strict';
import test from 'node:test';
import type { Agent } from '../../types';
import type { ChatSession } from '../../store/chat';
import { projectMonsoonIndicators } from './monsoon-sidebar-indicators';

test('Agent and session lights use the newest read and reply facts, including replies received elsewhere', () => {
  const agent = { id: 'agent', model: 'provider:legacy' } as Agent;
  const readAt = '2026-01-01T10:00:00Z';
  const repliedAt = '2026-01-01T10:01:00Z';
  const visible: ChatSession = { id: 'conversation', agentId: agent.id, agentName: 'Agent', title: 'Session',
    revision: 1, messages: [], model: agent.model, systemPrompt: '', createdAt: readAt, updatedAt: readAt,
    lastReadAt: readAt, unreadCount: 0 };
  const base = { agents: [agent], providerIds: new Set(['provider']), selectedAgentId: agent.id,
    activeSessionId: visible.id, activeModel: agent.model, visibleSessions: [visible], liveRunIds: new Map(),
    sessionsByAgent: new Map([[agent.id, [{ ...visible, revision: 2, updatedAt: repliedAt, unreadCount: 1 }]]]),
    runsBySession: new Map([[visible.id, { operationId: visible.id, title: 'Run', agentId: agent.id, runId: 'run',
      status: 'completed' as const, updatedAt: readAt }]]) };
  const initial = projectMonsoonIndicators(base);
  assert.equal(initial.sessionIndicators.get(visible.id), 'unread');
  assert.equal(initial.agentIndicators.get(agent.id), 'unread');
  assert.equal(initial.visibleSessions[0].unreadCount, 1);
  const seen = projectMonsoonIndicators({ ...base, visibleSessions: [{ ...visible, lastReadAt: repliedAt }] });
  assert.equal(seen.sessionIndicators.get(visible.id), 'idle');
  assert.equal(seen.agentIndicators.get(agent.id), 'idle');
  assert.equal(projectMonsoonIndicators({ ...base, providerIds: new Set() }).agentIndicators.get(agent.id), 'error');
});
