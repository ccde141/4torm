import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { agentSessionsDir } from '../../../services/data-paths.js';
import type { InheritedDelegation, MonsoonBranchDelegationReader } from '../../../shared/monsoon-branch-history.js';

export type { MonsoonBranchDelegationReader };

export function branchDelegationsFile(dataDir: string, agentId: string, sessionId: string): string {
  return path.join(agentSessionsDir(dataDir, agentId), sessionId + '.branch-delegations');
}

export async function readBranchDelegations(dataDir: string, agentId: string, sessionId: string): Promise<InheritedDelegation[]> {
  let text: string;
  try { text = await fs.readFile(branchDelegationsFile(dataDir, agentId, sessionId), 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  const snapshot = JSON.parse(text);
  if (snapshot?.sessionId !== sessionId || snapshot.agentId !== agentId || !Array.isArray(snapshot.records)
    || !snapshot.records.every((r: InheritedDelegation) => r && typeof r.id === 'string' && Array.isArray(r.reports)
      && Array.isArray(r.activity) && Array.isArray(r.events) && Array.isArray(r.handoffs)
      && Array.isArray(r.commands) && Array.isArray(r.toolResults))) throw new Error('会话分支的委托历史无效');
  return snapshot.records;
}

export async function stageBranchDelegations(dataDir: string, source: { agentId: string; id: string },
  targetId: string, stageFile: string, capture?: MonsoonBranchDelegationReader): Promise<ReadonlyMap<string, string>> {
  const inherited = await readBranchDelegations(dataDir, source.agentId, source.id);
  const own = capture ? await capture({ agentId: source.agentId, sessionId: source.id }) : [];
  const ids = new Map<string, string>();
  const copyId = (id: string) => {
    let target = ids.get(id);
    if (!target) { target = randomUUID(); ids.set(id, target); }
    return target;
  };
  const records = [...inherited, ...own].map(record => ({
    ...record, id: copyId(record.id),
    commands: record.commands.map(c => ({ ...c, id: copyId(c.id), ...(c.requestId && { requestId: copyId(c.requestId) }) })),
    reports: record.reports.map(r => ({ ...r, id: copyId(r.id), receiptIds: r.receiptIds.map(copyId),
      ...(r.handoffId && { handoffId: copyId(r.handoffId) }) })),
    events: record.events.map(e => ({ ...e, id: copyId(e.id), sourceId: copyId(e.sourceId), receiptIds: e.receiptIds.map(copyId) })),
    toolResults: record.toolResults.map(tool => ({ ...tool, id: copyId(tool.id) })),
    activity: record.activity.map(event => ({ ...event, id: copyId(event.id), collaborationId: copyId(record.id) })),
    handoffs: record.handoffs.map(h => ({ ...h, handoffId: copyId(h.handoffId),
      source: { ...h.source, receiptId: copyId(h.source.receiptId) }, ...(h.receiptId && { receiptId: copyId(h.receiptId) }),
      ...(h.operation && { operation: { operationId: copyId(h.operation.operationId), runId: copyId(h.operation.runId) } }) })),
  }));
  if (records.length) await fs.writeFile(stageFile, JSON.stringify({ agentId: source.agentId, sessionId: targetId, records }), { flag: 'wx' });
  return ids;
}
