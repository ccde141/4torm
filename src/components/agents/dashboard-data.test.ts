import assert from 'node:assert/strict';
import test from 'node:test';
import type { Agent } from '../../types';
import { loadDashboardSnapshot } from './dashboard-data';

test('Dashboard 一次刷新生成完整快照且不重复读取', async () => {
  const agents = [
    { id: 'agent-a', status: 'idle' },
    { id: 'agent-b', status: 'idle' },
    { id: 'agent-c', status: 'idle', busy: true, activeSurfaces: ['tide'] },
  ] as Agent[];
  const sessions = [{ id: 'session-a' }];
  const calls: string[] = [];

  const snapshot = await loadDashboardSnapshot({
    getAgentsWithActivity: async () => { calls.push('agents'); return { agents, activityAvailable: true }; },
    getAllSessions: async () => { calls.push('sessions'); return sessions; },
  });

  assert.deepEqual(calls, ['agents', 'sessions']);
  assert.equal(snapshot.stats.totalAgents, 3);
  assert.equal(snapshot.stats.onlineAgents, 2);
  assert.equal(snapshot.stats.totalSessions, 1);
  assert.equal(snapshot.activityAvailable, true);
});

test('Dashboard 在会话统计完成前先交付 Agent 核心数据', async () => {
  const agents = [{ id: 'agent-fast', status: 'idle' }] as Agent[];
  let releaseSessions!: (sessions: unknown[]) => void;
  const sessions = new Promise<unknown[]>(resolve => { releaseSessions = resolve; });
  const applied: Array<{ agents: Agent[]; activityAvailable: boolean }> = [];

  const loading = loadDashboardSnapshot({
    getAgentsWithActivity: async () => ({ agents, activityAvailable: true }),
    getAllSessions: () => sessions,
  }, (ready, activityAvailable) => applied.push({ agents: ready, activityAvailable }));

  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(applied, [{ agents, activityAvailable: true }]);
  releaseSessions([]);
  await loading;
});

test('活动状态不可用时不把空闲统计为已确认可用', async () => {
  const snapshot = await loadDashboardSnapshot({
    getAgentsWithActivity: async () => ({
      agents: [{ id: 'agent-a', status: 'idle', busy: false }] as Agent[],
      activityAvailable: false,
    }),
    getAllSessions: async () => [],
  });
  assert.equal(snapshot.stats.onlineAgents, 0);
  assert.equal(snapshot.activityAvailable, false);
});

test('保存、刷新及新增 Agent 后，控制台仍按创建顺序排列', async () => {
  const legacy = { id: 'agent-legacy' } as Agent;
  const first = { id: 'agent-a', createdAt: '2026-12-03T10:00:00.000Z', updatedAt: '2026-12-03T10:00:00.000Z' } as Agent;
  const second = { ...first, id: 'agent-b', updatedAt: '2026-12-03T11:00:00.000Z' };
  const newest = { ...first, id: 'agent-new', createdAt: '2026-12-05T10:00:00.000Z' };
  for (const [incoming, expected] of [
    [[second, first, legacy], [legacy, first, second]],
    [[{ ...second, name: '已编辑', updatedAt: '2026-12-06T10:00:00.000Z' }, newest, first, legacy],
      [legacy, first, second, newest]],
  ] as const) {
    const input = [...incoming];
    const expectedIds = expected.map(agent => agent.id);
    const snapshot = await loadDashboardSnapshot({
      getAgentsWithActivity: async () => ({ agents: input, activityAvailable: true }),
      getAllSessions: async () => [],
    }, ready => assert.deepEqual(ready.map(agent => agent.id), expectedIds));
    assert.deepEqual(snapshot.agents.map(agent => agent.id), expectedIds);
    assert.deepEqual(input, incoming);
  }
});
