import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { observeAllFeature, observeFeature, type CollaborationProbeItem, type ObservationQuery } from '../../api/collaboration';
import { getSessionsByAgent, type ChatSession, type SessionReadReceipt } from '../../store/chat';
import type { Agent } from '../../types';
import { mergeSessionRead, sessionUsageKey } from './session-list-state';

const observationInterval = 2000;
const summaryInterval = 30000;
// Each page must preserve IDs and timestamps even with 500-character session titles.
const query: ObservationQuery = { view: 'summary', limit: 11, maxTextChars: 12000, maxTextLines: 200,
  fields: ['operationId', 'runId', 'agentId', 'status', 'phase', 'updatedAt'] };

export function useMonsoonIndicatorRead(active: boolean, agents: Agent[]) {
  const [sessionsByAgent, setSessionsByAgent] = useState(new Map<string, ChatSession[]>());
  const [runsBySession, setRunsBySession] = useState(new Map<string, CollaborationProbeItem>());
  const receipts = useRef(new Map<string, SessionReadReceipt>());
  const clock = useRef<{ serverTime: number; receivedAt: number } | undefined>(undefined);
  // The catalog also refreshes busy flags. Only membership changes restart observation.
  const membership = useMemo(() => agents.map(agent => agent.id).sort().join(','), [agents]);

  const readBoundary = useCallback((sessionId: string) => {
    const sample = clock.current;
    const updatedAt = runsBySession.get(sessionId)?.updatedAt;
    const runTime = Date.parse(updatedAt ?? '');
    if (!sample) return Number.isFinite(runTime) ? updatedAt : undefined;
    // Include external replies seen since the run ended. Only elapsed time comes from this device.
    const serverTime = sample.serverTime + (performance.now() - sample.receivedAt);
    return new Date(Number.isFinite(runTime) ? Math.max(serverTime, runTime) : serverTime).toISOString();
  }, [runsBySession]);

  const onSessionRead = useCallback((agentId: string, sessionId: string, receipt: SessionReadReceipt) => {
    const key = sessionUsageKey({ agentId, id: sessionId });
    const old = receipts.current.get(key);
    if (old && Date.parse(old.lastReadAt) >= Date.parse(receipt.lastReadAt)) return;
    receipts.current.set(key, receipt);
    setSessionsByAgent(previous => {
      const rows = previous.get(agentId);
      if (!rows) return previous;
      return new Map(previous).set(agentId, rows.map(row => row.id === sessionId ? mergeSessionRead(row, receipt) : row));
    });
  }, []);

  useEffect(() => {
    if (!active || !membership) return;
    const ids = membership.split(',');
    const controller = new AbortController();
    const { signal } = controller;
    const cache = new Map<string, { activity: string; refreshedAt: number }>();
    let revision: string | undefined;
    let activity = new Map<string, string>();
    let timer: ReturnType<typeof setTimeout>;

    const refresh = async () => {
      try {
        const page = await observeFeature('monsoon', query, signal);
        if (signal.aborted) return;
        const serverTime = Date.parse(page.observedAt);
        if (Number.isFinite(serverTime)) clock.current = { serverTime, receivedAt: performance.now() };
        if (!revision || revision !== page.revision) {
          if (page.truncated && !page.nextCursor) throw new Error('季风运行状态缺少分页游标');
          const runs = page.nextCursor ? page.items.concat(await observeAllFeature('monsoon',
            { ...query, cursor: page.nextCursor }, signal)) : page.items;
          if (signal.aborted) return;
          setRunsBySession(new Map(runs.map(run => [run.operationId, run])));
          activity = activityByAgent(runs);
          revision = page.revision;
        }
      } catch (error) {
        if (signal.aborted) return;
        console.warn('[chat] 读取季风运行状态失败', error);
      }
      const now = Date.now();
      await Promise.all(ids.map(async agentId => {
        const prior = cache.get(agentId);
        const next = activity.get(agentId) ?? '';
        if (prior && now - prior.refreshedAt < summaryInterval && prior.activity === next) return;
        try {
          const rows = await getSessionsByAgent(agentId, signal);
          if (signal.aborted) return;
          cache.set(agentId, { activity: next, refreshedAt: now });
          setSessionsByAgent(previous => {
            const summaries = rows.map(row => {
              const read = receipts.current.get(sessionUsageKey(row));
              return read ? mergeSessionRead(row, read) : row;
            });
            return new Map(previous).set(agentId, summaries);
          });
        } catch (error) {
          if (!signal.aborted) console.warn('[chat] 读取 Agent 会话摘要失败', agentId, error);
        }
      }));
      if (!signal.aborted) timer = setTimeout(() => { void refresh(); }, observationInterval);
    };
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); clock.current = undefined; };
  }, [active, membership]);

  return { sessionsByAgent, runsBySession, onSessionRead, readBoundary };
}

/** Transitions refresh the affected Agent's summaries. Phase ticks keep using the same list. */
function activityByAgent(runs: CollaborationProbeItem[]): Map<string, string> {
  const entries = new Map<string, string[]>();
  for (const run of runs) {
    if (!run.agentId) continue;
    const rows = entries.get(run.agentId) ?? [];
    rows.push(JSON.stringify([run.operationId, run.runId, run.status]));
    entries.set(run.agentId, rows);
  }
  return new Map([...entries].map(([id, rows]) => [id, rows.sort().join('\n')]));
}
