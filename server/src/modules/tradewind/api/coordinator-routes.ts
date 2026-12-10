import type { FastifyInstance } from 'fastify';
import type { CollaborationContext } from '../../../engine/collaboration/contracts.js';
import { isSessionDelegationOwner, type DelegationRecord, type SessionDelegationOwner } from '../../../engine/delegation/public.js';
import { frameworkError } from '../../../engine/shared/framework-error.js';
import { humanContext } from '../../../routes/collaboration-context.js';
import { initSSE, pushSSE, startHeartbeat } from '../../../utils/sse.js';
import { isTradewindCoordinatorCall, type TradewindCoordinatorTrace } from '../runtime/coordinator-trace.js';

interface Options {
  observation: {
    list(feature: string): Promise<DelegationRecord[]>;
    read(feature: string, id: string): Promise<DelegationRecord | null>;
  };
  trace: TradewindCoordinatorTrace;
  sourceTitle(owner: SessionDelegationOwner): Promise<string | undefined>;
  recentRuns(limit: number): Promise<unknown>;
}

export async function tradewindCoordinatorRoutes(app: FastifyInstance, { observation, trace, sourceTitle, recentRuns }: Options) {
  async function project(record: DelegationRecord) {
    const owner = record.initiator ?? record.owner;
    const sessionOwner = isSessionDelegationOwner(owner) ? owner : undefined;
    const title = sessionOwner ? await sourceTitle(sessionOwner).catch(() => undefined) : undefined;
    const workflowId = record.selectedResourceId ?? record.resourceId;
    const report = [...record.reports].reverse().find(item => item.kind === 'delivery' || item.kind === 'question')
      ?? record.reports.at(-1);
    return {
      id: record.id, objective: record.objective, state: record.status, updatedAt: record.updatedAt,
      ...(sessionOwner ? { sourceSessionId: sessionOwner.sessionId } : {}),
      ...(title ? { sourceTitle: title } : {}),
      ...(workflowId ? { workflowId } : {}),
      ...(record.modelFallback ? { fallback: record.modelFallback } : {}),
      reportSummary: report?.text.slice(0, 320),
    };
  }

  async function readVisible(id: string, context: CollaborationContext) {
    if (!isTradewindCoordinatorCall(id)) throw failure('validation', '统筹调用标识无效');
    const record = await observation.read('tradewind', id);
    if (!record || !visible(record, context)) throw failure('not_found', '统筹调用不可见或已不存在');
    return record;
  }

  const streams = new Set<() => void>();
  app.addHook('preClose', async () => { for (const close of streams) close(); });
  app.get<{ Querystring: { limit?: string } }>('/overview/runs', request => {
    requireTradewindObservation(humanContext(request));
    return recentRuns(overviewLimit(request.query.limit, 12));
  });
  app.get<{ Querystring: { cursor?: string; limit?: string } }>('/coordinator/calls', async request => {
    const context = requireTradewindObservation(humanContext(request));
    const limit = overviewLimit(request.query.limit, 12);
    const cursor = request.query.cursor !== undefined ? readCursor(request.query.cursor) : undefined;
    const records = (await observation.list('tradewind')).filter(record => visible(record, context));
    const available = cursor ? records.filter(record => record.updatedAt < cursor.at
      || (record.updatedAt === cursor.at && record.id > cursor.id)) : records;
    const page = available.slice(0, limit);
    const counts = { running: 0, pending: 0, delivered: 0 };
    for (const { status } of records) {
      if (status === 'running' || status === 'queued' || status === 'waiting') counts.running++;
      else if (status === 'completed' || status === 'delivery') counts.delivered++;
      else counts.pending++;
    }
    const last = page.at(-1);
    const fallback = records.find(record => record.modelFallback)?.modelFallback;
    const activeCall = records.find(record => record.status === 'running')
      ?? records.find(record => record.status === 'queued' || record.status === 'waiting');
    return { items: await Promise.all(page.map(project)), counts, ...(fallback ? { fallback } : {}),
      ...(activeCall ? { activeCallId: activeCall.id } : {}),
      ...(last && available.length > limit ? { nextCursor: `${last.updatedAt}|${last.id}` } : {}) };
  });
  app.get<{ Params: { id: string } }>('/coordinator/calls/:id', async request => {
    const record = await readVisible(request.params.id, requireTradewindObservation(humanContext(request)));
    const [call, entries] = await Promise.all([project(record), trace.read(record.id)]);
    const events = [...entries.flatMap(entry => {
      if (!entry.text || (entry.tool === 'coordinator_model_fallback'
        && record.reports.some(report => report.text === entry.text))) return [];
      const type = entry.type === 'tool-call' || entry.type === 'tool-result' ? 'tool'
        : entry.type === 'error' ? 'notice' : entry.type === 'token' ? 'report' : 'reasoning';
      return [{ type, text: entry.text, at: entry.at, ...(entry.tool ? { tool: entry.tool } : {}) }];
    }), ...record.reports.slice(-32).map(report => ({
      type: report.kind === 'information' ? 'notice' : 'report', text: report.text, at: report.createdAt,
    }))].sort((a, b) => a.at.localeCompare(b.at));
    return { call, events };
  });
  app.get<{ Params: { id: string } }>('/coordinator/calls/:id/events', async (request, reply) => {
    const context = requireTradewindObservation(humanContext(request));
    const { id } = await readVisible(request.params.id, context);
    reply.hijack();
    initSSE(reply);
    let closed = false;
    const stopHeartbeat = startHeartbeat(reply);
    const unsubscribe = trace.subscribe(notice => {
      if (closed || notice.id !== id) return;
      if ((notice.record && !visible(notice.record, context)) || reply.raw.writableLength > 64_000) close();
      else pushSSE(reply, { type: notice.error ? 'trace-error' : 'changed' });
    });
    function close() {
      if (closed) return;
      closed = true;
      streams.delete(close);
      unsubscribe();
      stopHeartbeat();
      reply.raw.end();
    }
    streams.add(close);
    reply.raw.once('close', close);
    pushSSE(reply, { type: 'snapshot' });
  });
}

export function requireTradewindObservation(context: CollaborationContext) {
  if (!context.permissions.has('observe') || !context.enabledFeatures.has('tradewind')) {
    throw failure('permission', '没有信风统筹的查看权限');
  }
  return context;
}

export function overviewLimit(value: string | undefined, fallback: number): number {
  const limit = value === undefined ? fallback : Number(value);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 40) throw failure('validation', '列表数量无效');
  return limit;
}

function visible(record: DelegationRecord, context: CollaborationContext) {
  const ownerFeature = (owner: DelegationRecord['owner']) => isSessionDelegationOwner(owner) ? 'monsoon' : owner.feature;
  return record.feature === 'tradewind' && ['tradewind', ownerFeature(record.owner), ownerFeature(record.initiator ?? record.owner),
    ...record.handoffs.flatMap(item => [item.source.feature, item.target.feature])]
    .every(feature => context.enabledFeatures.has(feature));
}

function readCursor(value: string) {
  const [at, id, extra] = value.split('|');
  if (extra !== undefined || !Number.isFinite(Date.parse(at)) || !id || !isTradewindCoordinatorCall(id)) {
    throw failure('validation', '统筹列表游标无效');
  }
  return { at, id };
}

function failure(kind: 'permission' | 'validation' | 'not_found', message: string) {
  return frameworkError({ code: `TRADEWIND_COORDINATOR_${kind.toUpperCase()}`, kind,
    message, source: 'tradewind.coordinator.view', retryable: false });
}
