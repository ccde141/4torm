import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import net from 'node:net';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { createDesktopBrowserBridge, createDesktopBrowserBridgeServer } = require('../electron/desktop-browser-bridge.cjs') as {
  createDesktopBrowserBridge(deps: { token: string; registry: unknown; requestTimeoutMs?: number }): { handle(input: unknown): Promise<unknown>; revoke(): void };
  createDesktopBrowserBridgeServer(deps: { bridge: { handle(input: unknown): Promise<unknown> }; endpoint: string }): { listen(): Promise<void>; close(): Promise<void> };
};
const { createDesktopBrowserEndpoint } = require('../electron/desktop-browser-endpoint.cjs') as {
  createDesktopBrowserEndpoint(): { endpoint: string; secure(): void; cleanup(): void };
};

test('Electron hides its directly managed server process window without a shell', () => {
  const main = fs.readFileSync('electron/main.cjs', 'utf8');

  assert.match(main, /spawn\(nodeRuntime, \['--import', tsxLoader, 'src\/index\.ts'\],[\s\S]*?windowsHide: true,[\s\S]*?shell: false/);
});

test('desktop browser bridge authenticates open and returns a JSON-safe frame', async () => {
  const calls: unknown[] = [];
  const bridge = createDesktopBrowserBridge({
    token: 'secret',
    registry: {
      create: async (...args: unknown[]) => { calls.push(['create', ...args]); },
      inspect: async (...args: unknown[]) => {
        calls.push(['inspect', ...args]);
        return { frame: Buffer.from('frame'), title: 'Page', url: 'https://example.test', text: 'Body', targets: [] };
      },
    },
  });

  const result = await bridge.handle({ id: 'request-a', token: 'secret', action: 'open', payload: { executionId: 'exec-a', url: 'https://example.test' } });

  assert.deepEqual(calls, [['create', 'exec-a', 'https://example.test'], ['inspect', 'exec-a']]);
  assert.deepEqual(result, {
    id: 'request-a',
    ok: true,
    result: { frame: Buffer.from('frame').toString('base64'), title: 'Page', url: 'https://example.test', text: 'Body', targets: [] },
  });
});

test('desktop browser bridge returns a real authorization failure', async () => {
  const bridge = createDesktopBrowserBridge({ token: 'secret', registry: {} });

  const result = await bridge.handle({ id: 'request-a', token: 'wrong', action: 'inspect', payload: { executionId: 'exec-a' } });

  assert.deepEqual(result, { id: 'request-a', ok: false, error: 'desktop browser bridge is unauthorized' });
});

test('desktop browser bridge preserves event arrays instead of encoding them as captures', async () => {
  const bridge = createDesktopBrowserBridge({
    token: 'secret',
    registry: { drainEvents: async () => [{ source: 'human', type: 'click', detail: 'button' }] },
  });

  const result = await bridge.handle({ id: 'request-a', token: 'secret', action: 'events', payload: { executionId: 'exec-a' } });

  assert.deepEqual(result, { id: 'request-a', ok: true, result: [{ source: 'human', type: 'click', detail: 'button' }] });
});

test('desktop browser bridge server rejects malformed JSON and closes cleanly', async () => {
  const address = createDesktopBrowserEndpoint();
  const { endpoint } = address;
  const server = createDesktopBrowserBridgeServer({
    ...address,
    bridge: { handle: async () => ({ id: 'request-a', ok: true, result: { frame: '' } }) },
  });
  await server.listen();

  const malformed = await request(endpoint, '{bad json}\n');
  const accepted = await request(endpoint, '{"id":"request-a"}\n');
  await server.close();

  assert.deepEqual(JSON.parse(malformed), { id: null, ok: false, error: 'desktop browser bridge request is invalid JSON' });
  assert.deepEqual(JSON.parse(accepted), { id: 'request-a', ok: true, result: { frame: '' } });
});

function request(endpoint: string, message: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(endpoint);
    let response = '';
    socket.setEncoding('utf8');
    socket.once('connect', () => socket.write(message));
    socket.on('data', chunk => { response += chunk; if (response.includes('\n')) socket.end(); });
    socket.once('error', reject);
    socket.once('close', () => resolve(response.trim()));
  });
}

test('desktop browser bridge allows navigation to progress during independent inspections', async () => {
  const capture = { frame: Buffer.from('frame'), title: 'Page', url: 'https://example.test', text: 'Body', targets: [] };
  const calls: string[] = [];
  const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const bridge = createDesktopBrowserBridge({
    token: 'secret',
    registry: {
      inspect: async () => { calls.push('inspect-start'); await delay(50); calls.push('inspect-end'); return capture; },
      navigate: async () => { calls.push('navigate'); return capture; },
    },
  });

  const results = await Promise.all([
    bridge.handle({ id: 'r1', token: 'secret', action: 'inspect', payload: { executionId: 'exec-a' } }),
    bridge.handle({ id: 'r2', token: 'secret', action: 'inspect', payload: { executionId: 'exec-a' } }),
    bridge.handle({ id: 'r3', token: 'secret', action: 'navigate', payload: { executionId: 'exec-a', url: 'https://other.test' } }),
  ]) as Array<{ id: string; ok: boolean; result: unknown }>;

  assert.deepEqual(calls, ['inspect-start', 'inspect-start', 'navigate', 'inspect-end', 'inspect-end']);
  assert.deepEqual(results.map(item => item.ok), [true, true, true]);
  assert.deepEqual(results[0].result, results[1].result);
  assert.deepEqual(results[2].result, { frame: Buffer.from('frame').toString('base64'), title: 'Page', url: 'https://example.test', text: 'Body', targets: [] });
});

test('desktop browser bridge times out a stuck capture and releases the surface queue', async () => {
  const capture = { frame: Buffer.from('frame'), title: 'Page', url: 'https://example.test', text: 'Body', targets: [] };
  const calls: string[] = [];
  const bridge = createDesktopBrowserBridge({
    token: 'secret',
    requestTimeoutMs: 20,
    registry: {
      inspect: async () => { calls.push('inspect'); return new Promise(() => undefined); },
      navigate: async () => { calls.push('navigate'); return capture; },
    },
  });

  const first = await bridge.handle({ id: 'r1', token: 'secret', action: 'inspect', payload: { executionId: 'exec-a' } }) as { ok: boolean; error: string };
  const second = await bridge.handle({ id: 'r2', token: 'secret', action: 'navigate', payload: { executionId: 'exec-a', url: 'https://other.test' } }) as { ok: boolean };

  assert.deepEqual(first, { id: 'r1', ok: false, error: 'desktop browser inspect timed out' });
  assert.equal(second.ok, true);
  assert.deepEqual(calls, ['inspect', 'navigate']);
});

test('desktop browser bridge sends each distinct interaction to the renderer', async () => {
  const capture = { frame: Buffer.from('frame'), title: 'Page', url: 'https://example.test', text: 'Body', targets: [] };
  const calls: string[] = [];
  const bridge = createDesktopBrowserBridge({
    token: 'secret',
    registry: {
      interact: async (_id: string, payload: { key: string }) => { calls.push(payload.key); return capture; },
    },
  });

  await Promise.all(['ArrowDown', 'Enter'].map((key, index) => bridge.handle({
    id: String(index), token: 'secret', action: 'interact', payload: { executionId: 'exec-a', action: 'press', key },
  })));
  assert.deepEqual(calls, ['ArrowDown', 'Enter']);
});

test('an unfinished screenshot does not block inspection or input', async () => {
  let finish!: (value: unknown) => void;
  const frame = new Promise(resolve => { finish = resolve; });
  const observation = { title: 'Page', url: 'https://example.test', text: 'Ready', targets: [] };
  const bridge = createDesktopBrowserBridge({ token: 'secret', registry: {
    screenshot: () => frame, inspect: () => observation, interact: () => observation,
  } });
  const send = (action: string) => bridge.handle({ id: action, token: 'secret', action, payload: { executionId: 'exec-a' } });
  const screenshot = send('screenshot');
  assert.deepEqual(await send('inspect'), { id: 'inspect', ok: true, result: observation });
  assert.deepEqual(await send('interact'), { id: 'interact', ok: true, result: observation });
  finish({ ...observation, frame: Buffer.from('image') });
  assert.deepEqual(await screenshot, { id: 'screenshot', ok: true, result: { ...observation, frame: 'aW1hZ2U=' } });
});

test('desktop browser bridge closes a newly created surface if initial inspect fails', async () => {
  const closed: string[] = [];
  const bridge = createDesktopBrowserBridge({
    token: 'secret',
    registry: {
      create: async () => undefined,
      inspect: async () => { throw new Error('inspect failed'); },
      close: (id: string) => { closed.push(id); },
    },
  });

  const result = await bridge.handle({ id: 'r1', token: 'secret', action: 'open', payload: { executionId: 'exec-a', url: 'https://example.test' } });

  assert.deepEqual(result, { id: 'r1', ok: false, error: 'inspect failed' });
  assert.deepEqual(closed, ['exec-a']);
});

test('desktop browser bridge keeps an existing surface intact when a retried open fails inspect', async () => {
  const closed: string[] = [];
  const bridge = createDesktopBrowserBridge({
    token: 'secret',
    registry: {
      create: async () => { throw new Error('surface already exists'); },
      inspect: async () => { throw new Error('temporary inspect timeout'); },
      close: (id: string) => { closed.push(id); },
    },
  });

  const result = await bridge.handle({ id: 'r1', token: 'secret', action: 'open', payload: { executionId: 'exec-a', url: 'https://example.test' } });

  assert.deepEqual(result, { id: 'r1', ok: false, error: 'temporary inspect timeout' });
  assert.deepEqual(closed, []);
});

test('revoking the old bridge prevents queued and newly arriving operations', async () => {
  const calls: string[] = [];
  const entered = Promise.withResolvers<void>();
  const first = Promise.withResolvers<unknown>();
  const bridge = createDesktopBrowserBridge({ token: 'secret', registry: {
    navigate: async () => { calls.push('navigate'); entered.resolve(); return first.promise; },
    setInputEnabled: () => { calls.push('set-control'); },
  } });
  const send = (action: string) => bridge.handle({ id: action, token: 'secret', action,
    payload: { executionId: 'exec-a', url: 'https://example.test', control: 'human' } });
  const pending = send('navigate');
  await entered.promise;
  const queued = send('set-control');
  bridge.revoke();
  first.resolve(undefined);
  assert.deepEqual(await queued, { id: 'set-control', ok: false, error: 'desktop browser bridge is closed' });
  assert.deepEqual(await send('inspect'), { id: 'inspect', ok: false, error: 'desktop browser bridge is closed' });
  assert.deepEqual(await pending, { id: 'navigate', ok: false, error: 'desktop browser bridge is closed' });
  assert.deepEqual(calls, ['navigate']);
});
