import type { FastifyReply } from 'fastify';
import { frameworkError } from '../engine/shared/framework-error.js';
import { frameworkSseErrorFromUnknown } from '../engine/shared/framework-error-transport.js';
import { initSSE } from '../utils/sse.js';

interface SnapshotView {
  snapshot(): Promise<unknown>;
  subscribe(changed: () => void): (() => void) | undefined;
}

export function streamFeedback(reply: FastifyReply, view: SnapshotView, controller: AbortController,
  streams: Set<() => void>): void {
  const raw = reply.raw;
  let release: (() => void) | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let started = false;
  let closed = false;
  let dirty = true;
  let reading = false;
  let lastPayload: string | undefined;

  function close() {
    if (closed) return;
    closed = true;
    streams.delete(close);
    raw.off('close', close);
    raw.off('error', close);
    raw.off('drain', refresh);
    clearInterval(heartbeat);
    controller.abort();
    release?.();
    if (started && !raw.destroyed && !raw.writableEnded) raw.end();
  }

  function fail(error: unknown) {
    if (closed) return;
    const output = frameworkSseErrorFromUnknown(error, 'feedback.stream');
    reply.log.warn({ code: output.code }, '反馈流读取失败');
    try {
      if (!raw.destroyed) raw.write(`event: feedback-error\ndata: ${JSON.stringify(output)}\n\n`);
    } finally {
      close();
    }
  }

  async function refresh() {
    if (!started || closed || reading || !dirty || raw.writableNeedDrain) return;
    dirty = false;
    reading = true;
    try {
      const payload = JSON.stringify(await view.snapshot());
      if (!closed && !raw.destroyed && payload !== lastPayload) {
        raw.write(`data: ${payload}\n\n`);
        lastPayload = payload;
      }
    } catch (error) { fail(error); }
    finally {
      reading = false;
      if (dirty) void refresh();
    }
  }

  try {
    if (raw.destroyed || reply.request.raw.aborted) { close(); return; }
    release = view.subscribe(() => {
      if (closed) return;
      dirty = true;
      void refresh();
    });
    if (!release) throw frameworkError({
      code: 'FEEDBACK_SUBSCRIPTION_UNAVAILABLE', kind: 'not_found', retryable: false,
      message: '该运行未提供实时反馈订阅，可以查询状态快照', source: 'feedback.stream',
    });
    if (raw.destroyed || reply.request.raw.aborted) { close(); return; }
    streams.add(close);
    raw.once('close', close);
    raw.once('error', close);
    raw.on('drain', refresh);
    reply.hijack();
    started = true;
    initSSE(reply);
    heartbeat = setInterval(() => {
      if (!closed && !raw.writableNeedDrain) raw.write(': heartbeat\n\n');
    }, 15_000);
    heartbeat.unref();
    void refresh();
  } catch (error) {
    if (started) fail(error);
    else {
      close();
      throw error;
    }
  }
}
