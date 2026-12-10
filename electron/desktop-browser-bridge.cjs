'use strict';

const net = require('node:net');
const MAX_REQUEST_BYTES = 32 * 1024 * 1024;

function createDesktopBrowserBridge({ token, registry, requestTimeoutMs = 25_000 }) {
  const queues = new Map();
  const screenshots = new Map();
  let revoked = false;

  function assertCurrent() {
    if (revoked) throw new Error('desktop browser bridge is closed');
  }

  async function handle(input) {
    const id = typeof input?.id === 'string' ? input.id : null;
    try {
      if (!id) throw new Error('desktop browser request id is invalid');
      if (input.token !== token) throw new Error('desktop browser bridge is unauthorized');
      assertCurrent();
      const result = await run(input.action, input.payload);
      assertCurrent();
      return { id, ok: true, result: encodeResult(input.action, result) };
    } catch (error) {
      return { id, ok: false, error: error.message };
    }
  }

  function run(action, payload) {
    if (action === 'screenshot') {
      const id = requireExecutionId(payload?.executionId);
      const current = screenshots.get(id);
      if (current) return current;
      const capture = withTimeout(dispatch(registry, action, payload), requestTimeoutMs, 'desktop browser screenshot timed out')
        .finally(() => screenshots.delete(id));
      screenshots.set(id, capture);
      return capture;
    }
    if (['inspect', 'events', 'close'].includes(action)) {
      return withTimeout(dispatch(registry, action, payload), requestTimeoutMs, `desktop browser ${action} timed out`);
    }
    return runCapture(action, payload);
  }

  function runCapture(action, payload) {
    const executionId = requireExecutionId(payload?.executionId);
    const tail = (queues.get(executionId) ?? Promise.resolve()).then(() => undefined, () => undefined);
    let expired = false;
    const promise = withTimeout(
      tail.then(() => {
        assertCurrent();
        if (!expired) return dispatch(registry, action, payload);
      }),
      requestTimeoutMs,
      'desktop browser bridge request timed out',
    ).finally(() => { expired = true; });
    const settled = promise.then(() => undefined, () => undefined);
    // A request that expires in the queue must keep its predecessor in the chain and never run later.
    const queueTail = tail.then(() => settled);
    queues.set(executionId, queueTail);
    void queueTail.then(() => {
      if (queues.get(executionId) === queueTail) queues.delete(executionId);
    });
    return promise;
  }

  return { handle, revoke() { revoked = true; } };
}

function withTimeout(operation, timeoutMs, message) {
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1) return operation;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    timer.unref?.();
  });
  return Promise.race([operation, timeout]).finally(() => clearTimeout(timer));
}

async function dispatch(registry, action, payload) {
  const executionId = requireExecutionId(payload?.executionId);
  if (action === 'open') {
    let created = false;
    try {
      await registry.create(executionId, requireUrl(payload?.url));
      created = true;
    } catch (error) {
      // 桥接响应丢失后，客户端可能用同一 executionId 重试 open；已存在的 surface 直接复用。
      if (!/surface already exists/.test(error?.message ?? '')) throw error;
    }
    try {
      return await registry.inspect(executionId);
    } catch (error) {
      if (created) registry.close?.(executionId);
      throw error;
    }
  }
  if (action === 'navigate') return registry.navigate(executionId, requireUrl(payload?.url));
  if (action === 'inspect') return registry.inspect(executionId);
  if (action === 'screenshot') return registry.screenshot(executionId);
  if (action === 'interact') return registry.interact(executionId, payload);
  if (action === 'set-control') {
    if (!['agent', 'human'].includes(payload.control)) throw new Error('desktop browser control is invalid');
    registry.setInputEnabled(executionId, payload.control === 'human');
    return payload.control;
  }
  if (action === 'wait') return registry.wait(executionId, payload?.ms);
  if (action === 'events') return registry.drainEvents(executionId);
  if (action === 'close') {
    registry.close(executionId);
    return undefined;
  }
  throw new Error('desktop browser action is unsupported');
}

function requireExecutionId(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9-]{1,128}$/.test(value)) throw new Error('desktop browser execution id is invalid');
  return value;
}

function requireUrl(value) {
  if (typeof value !== 'string') throw new Error('desktop browser URL is invalid');
  return value;
}

function encodeCapture(capture) {
  return { ...capture, frame: capture.frame.toString('base64') };
}

function encodeResult(action, result) {
  if (!Buffer.isBuffer(result?.frame) || action === 'events') return result;
  return encodeCapture(result);
}

function createDesktopBrowserBridgeServer({ bridge, endpoint, secure = () => {}, cleanup = () => {} }) {
  if (!bridge || typeof bridge.handle !== 'function') throw new Error('desktop browser bridge handler is invalid');
  if (typeof endpoint !== 'string' || !endpoint) throw new Error('desktop browser bridge endpoint is invalid');
  const connections = new Set();
  let closing;
  const server = net.createServer(socket => {
    connections.add(socket);
    socket.once('close', () => connections.delete(socket));
    socket.on('error', () => socket.destroy());
    bindConnection(socket, bridge);
  });

  const close = () => closing ??= new Promise((resolve, reject) => {
    bridge.revoke?.();
    for (const socket of connections) socket.destroy();
    const finished = error => {
      try { cleanup(); }
      catch (failure) { reject(failure); return; }
      if (error && error.code !== 'ERR_SERVER_NOT_RUNNING') reject(error);
      else resolve();
    };
    server.close(finished);
  });

  return {
    listen: () => new Promise((resolve, reject) => {
      if (closing) { reject(new Error('desktop browser bridge is closed')); return; }
      const failed = error => { void close().then(() => reject(error), reject); };
      server.once('error', failed);
      try {
        server.listen(endpoint, () => {
          server.off('error', failed);
          try { secure(); resolve(); }
          catch (error) { failed(error); }
        });
      } catch (error) { server.off('error', failed); failed(error); }
    }),
    close,
  };
}

function bindConnection(socket, bridge) {
  let pending = '';
  socket.setEncoding('utf8');
  socket.on('data', chunk => {
    pending += chunk;
    if (Buffer.byteLength(pending) > MAX_REQUEST_BYTES) {
      socket.end(JSON.stringify({ id: null, ok: false, error: 'desktop browser bridge request is too large' }) + '\n');
      return;
    }
    let newline;
    while ((newline = pending.indexOf('\n')) >= 0) {
      const line = pending.slice(0, newline).trim();
      pending = pending.slice(newline + 1);
      if (line) void reply(socket, bridge, line);
    }
  });
}

async function reply(socket, bridge, line) {
  let input;
  try { input = JSON.parse(line); }
  catch { socket.write(JSON.stringify({ id: null, ok: false, error: 'desktop browser bridge request is invalid JSON' }) + '\n'); return; }
  const result = await bridge.handle(input);
  if (!socket.destroyed) socket.write(JSON.stringify(result) + '\n');
}

module.exports = { createDesktopBrowserBridge, createDesktopBrowserBridgeServer };
