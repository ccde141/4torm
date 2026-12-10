import { useCallback, useEffect, useRef, useState } from 'react';
import { listTasks, type TideTask } from '../../api/tide';
import {
  observeAllFeature,
  type CollaborationProbeItem,
} from '../../api/collaboration';
import { createLatestRequestGuard } from '../../lib/latest-request';
import { visibleTideOverview, type ScopedTideOverview } from './tide-overview-scope';

export function useTideOverview(selectedAgentId: string | undefined, active: boolean) {
  const [snapshot, setSnapshot] = useState<ScopedTideOverview<TideTask, CollaborationProbeItem>>({
    agentId: null, tasks: [], probes: [],
  });
  const [failure, setFailure] = useState<{ agentId: string | null; message: string }>();
  const guard = useRef(createLatestRequestGuard());

  const refresh = useCallback(async () => {
    const request = guard.current.begin();
    const agentId = selectedAgentId ?? null;
    const update = (part: Partial<Pick<typeof snapshot, 'tasks' | 'probes'>>) => {
      if (!request.isCurrent()) return;
      setSnapshot(current => request.isCurrent() ? {
        ...(current.agentId === agentId ? current : { agentId, tasks: [], probes: [] }), ...part,
      } : current);
    };
    const results = await Promise.allSettled([
      listTasks().then(allTasks => update({ tasks: agentId ? allTasks.filter(task => task.agentId === agentId) : allTasks })),
      observeAllFeature('tide', { view: 'summary', limit: 200 }).then(probes => update({ probes })),
    ]);
    if (!request.isCurrent()) return;
    const errors = results.flatMap(result => result.status === 'rejected'
      ? [result.reason instanceof Error ? result.reason.message : String(result.reason)] : []);
    setFailure(errors.length ? { agentId, message: errors.join(' · ') } : undefined);
  }, [selectedAgentId]);

  useEffect(() => {
    void refresh();
    if (!active) return () => guard.current.cancel();
    const timer = setInterval(() => void refresh(), 3000);
    return () => { clearInterval(timer); guard.current.cancel(); };
  }, [active, refresh]);

  const scoped = visibleTideOverview(snapshot, selectedAgentId ?? null);
  return { ...scoped, error: failure?.agentId === (selectedAgentId ?? null)
    ? failure.message : undefined, refresh };
}
