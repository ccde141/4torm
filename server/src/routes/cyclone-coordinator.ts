import type { FastifyInstance } from 'fastify';
import type { CollaborationContext } from '../engine/collaboration/contracts.js';
import type { CollaborationRouter } from '../engine/collaboration/router.js';
import type { createDelegationObservation } from '../engine/delegation/observation.js';
import { isSessionDelegationOwner, type DelegationRecord } from '../engine/delegation/public.js';
import { frameworkError } from '../engine/shared/framework-error.js';
import { humanContext } from './collaboration-context.js';
import type { CycloneCoordinatorTrace } from '../modules/cyclone/public.js';
import { initSSE, startHeartbeat } from '../utils/sse.js';

interface Options {
  observation: ReturnType<typeof createDelegationObservation>;
  router: Pick<CollaborationRouter, 'invoke'>;
  trace?: Pick<CycloneCoordinatorTrace, 'read' | 'subscribe'>;
}

/** Human observation only: no execution, acknowledgement or acceptance endpoints. */
export async function cycloneCoordinatorRoutes(app: FastifyInstance, { observation, router, trace }: Options) {
  const streams = new Set<() => void>();
  app.addHook('onClose', async () => { for (const close of streams) close(); });
  app.get<{ Querystring: { page?: string } }>('/coordinator/calls', async request => {
    const context = authorize(humanContext(request));
    const page = Number(request.query.page ?? 0);
    if (!Number.isSafeInteger(page) || page < 0) throw failure('validation', '页码无效');
    const records = (await observation.list('cyclone')).filter(record => visible(record, context));
    const sources = new Map<string, Promise<Array<{ id: string; title: string }>>>();
    const items = await Promise.all(records.slice(page * 40, (page + 1) * 40).map(async record => {
      const source = record.initiator ?? record.owner;
      let sourceTitle: string | undefined;
      let sourceUnavailable = false;
      if (isSessionDelegationOwner(source)) {
        let pending = sources.get(source.agentId);
        if (!pending) {
          pending = router.invoke({ feature: 'monsoon', method: 'listSessions', input: { agentId: source.agentId } }, context)
            .then(value => value as Array<{ id: string; title: string }>);
          sources.set(source.agentId, pending);
        }
        try { sourceTitle = (await pending).find(item => item.id === source.sessionId)?.title; }
        catch { sourceUnavailable = true; }
      }
      return { id: record.id, source, sourceTitle, sourceUnavailable, objective: record.objective,
        status: record.status, updatedAt: record.updatedAt, createdAt: record.createdAt,
        resourceId: record.selectedResourceId ?? record.resourceId,
        latestReport: record.reports.at(-1)?.text.slice(0, 280) };
    }));
    return { items, total: records.length, page, counts: {
      working: records.filter(record => ['queued', 'running', 'waiting'].includes(record.status)).length,
      attention: records.filter(record => ['question', 'failed'].includes(record.status)).length,
      delivered: records.filter(record => ['delivery', 'completed'].includes(record.status)).length,
    } };
  });
  app.get<{ Params: { id: string } }>('/coordinator/calls/:id', async request => {
    const context = authorize(humanContext(request));
    if (!/^d-[a-f0-9]{64}$/.test(request.params.id)) throw failure('validation', '调用标识无效');
    const record = await observation.read('cyclone', request.params.id);
    if (!record || !visible(record, context)) throw failure('not_found', '调用记录不可见或已不存在');
    return detail(record);
  });
  app.get<{ Params: { id: string } }>('/coordinator/calls/:id/stream', async (request, reply) => {
    const context = authorize(humanContext(request));
    const id = request.params.id;
    if (!/^d-[a-f0-9]{64}$/.test(id)) throw failure('validation', '调用标识无效');
    const initial = await observation.read('cyclone', id);
    if (!initial || !visible(initial, context)) throw failure('not_found', '调用记录不可见或已不存在');
    if (!trace) throw failure('not_found', '统筹过程观察尚未接入');
    // Verify retained data before opening the stream; subscribe before the second read to close the race.
    await trace.read(id);
    reply.hijack(); initSSE(reply);
    let closed = false;
    let ready = false;
    let buffered: unknown[] = [];
    const send = (frame: unknown) => {
      if (closed) return;
      if (!ready) { if (buffered.length < 128) buffered.push(frame); else close(); return; }
      if (reply.raw.writableLength > 1_048_576) { close(); return; }
      reply.raw.write(`data: ${JSON.stringify(frame)}\n\n`);
    };
    const unsubscribe = trace.subscribe(notice => {
      if (notice.type === 'record') {
        if (notice.record.id !== id) return;
        if (!visible(notice.record, context)) { close(); return; }
        send({ type: 'record', record: detail(notice.record) });
      } else if (notice.type === 'trace' && notice.trace.id === id) send(notice);
      else if (notice.type === 'trace-error' && notice.id === id) send(notice);
    });
    const stopHeartbeat = startHeartbeat(reply);
    function close() {
      if (closed) return; closed = true;
      unsubscribe(); stopHeartbeat(); streams.delete(close); buffered = []; reply.raw.end();
    }
    streams.add(close); reply.raw.once('close', close);
    try {
      const [record, snapshot] = await Promise.all([observation.read('cyclone', id), trace.read(id)]);
      if (!record || !visible(record, context)) { close(); return; }
      ready = true;
      send({ type: 'snapshot', record: detail(record), trace: snapshot });
      for (const frame of buffered) send(frame);
      buffered = [];
    } catch { ready = true; send({ type: 'trace-error', id, message: '统筹过程记录读取失败' }); close(); }
  });
}

function detail(record: DelegationRecord) {
  return { id: record.id, revision: record.revision, generation: record.generation,
    objective: record.objective, status: record.status,
    source: record.initiator ?? record.owner, createdAt: record.createdAt, updatedAt: record.updatedAt,
    commands: record.commands, reports: record.reports, events: record.events,
    toolResults: record.toolResults, handoffs: record.handoffs, acceptance: record.acceptance };
}

function authorize(context: CollaborationContext) {
  if (!context.permissions.has('observe') || !context.enabledFeatures.has('cyclone')) {
    throw failure('permission', '没有气旋统筹的查看权限');
  }
  return context;
}

function visible(record: DelegationRecord, context: CollaborationContext) {
  const features = [record.feature, ...[record.owner, record.initiator ?? record.owner]
    .map(owner => isSessionDelegationOwner(owner) ? 'monsoon' : owner.feature),
  ...record.handoffs.flatMap(item => [item.source.feature, item.target.feature])];
  return features.every(feature => context.enabledFeatures.has(feature));
}

function failure(kind: 'permission' | 'validation' | 'not_found', message: string) {
  return frameworkError({ code: `CYCLONE_COORDINATOR_${kind.toUpperCase()}`, kind,
    message, source: 'cyclone.coordinator.view', retryable: false });
}
