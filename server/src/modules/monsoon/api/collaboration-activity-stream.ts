import type { FastifyInstance, FastifyReply } from 'fastify';
import type { CollaborationActivityView } from '../../../engine/collaboration/activity.js';
import type { CollaborationRouter } from '../../../engine/collaboration/router.js';
import { frameworkErrorFromUnknown } from '../../../engine/shared/framework-error.js';
import { humanContext } from '../../../routes/collaboration-context.js';
import { initSSE } from '../../../utils/sse.js';

export function registerMonsoonCollaborationActivity(app: FastifyInstance, router: CollaborationRouter): void {
  const streams = new Set<() => void>();
  let closing = false;
  app.addHook('preClose', async () => {
    closing = true;
    for (const close of [...streams]) close();
  });
  app.get('/collaboration-activity', async (request, reply) => {
    const activity = await router.prepareTransport('monsoon', 'collaborationActivity', request.query,
      humanContext(request)) as CollaborationActivityView;
    if (closing) return reply.code(503).send();
    if (reply.raw.destroyed || request.raw.aborted) return;
    streamActivity(reply, activity, streams);
  });
}

function streamActivity(reply: FastifyReply, activity: CollaborationActivityView, streams: Set<() => void>): void {
  const raw = reply.raw;
  let release: (() => void) | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let closed = false;
  let dirty = false;
  let reading = false;
  let lastPayload: string | undefined;

  function close() {
    if (closed) return;
    closed = true;
    streams.delete(close);
    raw.off('drain', refresh);
    clearInterval(heartbeat);
    release?.();
    if (!raw.destroyed && !raw.writableEnded) raw.end();
  }

  async function refresh() {
    if (closed || reading || !dirty || raw.writableNeedDrain) return;
    dirty = false;
    reading = true;
    try {
      const payload = JSON.stringify(await activity.snapshot());
      if (!closed && payload !== lastPayload) {
        raw.write(`data: ${payload}\n\n`);
        lastPayload = payload;
      }
    } catch (error) { fail(error); }
    finally {
      reading = false;
      if (dirty) void refresh();
    }
  }

  function fail(error: unknown) {
    if (closed) return;
    const { code } = frameworkErrorFromUnknown(error, 'monsoon.collaboration-activity');
    reply.log.warn({ code }, '协作动态读取失败');
    if (!raw.destroyed) raw.write(`event: activity-error\ndata: ${JSON.stringify({ code })}\n\n`);
    close();
  }

  streams.add(close);
  raw.once('close', close);
  raw.once('error', close);
  raw.on('drain', refresh);
  reply.hijack();
  initSSE(reply);
  const changed = () => { dirty = true; void refresh(); };
  try {
    release = activity.subscribe(changed);
    heartbeat = setInterval(() => {
      if (!closed && !raw.writableNeedDrain) raw.write(': heartbeat\n\n');
    }, 15_000);
    heartbeat.unref();
    changed();
  } catch (error) { fail(error); }
}
