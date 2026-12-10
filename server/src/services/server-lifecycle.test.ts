import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { request } from 'node:https';
import { createRequire } from 'node:module';
import { createServer, type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { agentRegistryFile, monsoonRunsDir, providersFile } from './data-paths.js';

const token = 'a'.repeat(64);
const entry = fileURLToPath(new URL('../index.ts', import.meta.url));
const desktopRequire = createRequire(import.meta.url);
const { shutdownOwnedServer } = desktopRequire('../../../electron/server-shutdown.cjs') as {
  shutdownOwnedServer(child: ChildProcess, token: string): Promise<string>;
};

test('a second backend exits before recovering a live data directory, including aliases', { timeout: 20_000 }, async t => {
  const root = await makeTempDir(t);
  const dataDir = path.join(root, 'data');
  const alias = path.join(root, 'alias');
  await fs.mkdir(dataDir);
  await fs.symlink(dataDir, alias, 'junction');
  const owner = startBackend(t, dataDir, 0);
  await owner.waitReady();
  const pendingWrite = path.join(dataDir, `active.json.${owner.child.pid}.123e4567-e89b-42d3-a456-426614174000.tmp`);
  await fs.writeFile(pendingWrite, 'partial');

  const contender = startBackend(t, alias, 0);
  const result = await contender.exit;
  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /DATA_DIRECTORY_IN_USE/);
  assert.equal(await fs.readFile(pendingWrite, 'utf8'), 'partial');

  // A terminated process cannot leave this directory locked on the release target.
  owner.child.kill('SIGKILL');
  await owner.exit;
  const replacement = startBackend(t, dataDir, 0);
  await replacement.waitReady();
  assert.equal(await fs.stat(pendingWrite).catch(error => error.code), 'ENOENT');
  requestShutdown(replacement.child, token);
  assert.equal((await replacement.exit).code, 0);
});

test('a bind conflict leaves recovery data untouched and releases its directory ownership', { timeout: 20_000 }, async t => {
  const dataDir = await makeTempDir(t);
  const pendingWrite = path.join(dataDir, 'abandoned.json.4321.123e4567-e89b-42d3-a456-426614174000.tmp');
  await fs.writeFile(pendingWrite, 'partial');
  const listener = createServer();
  listener.listen({ host: '127.0.0.1', port: 0 });
  await once(listener, 'listening');
  t.after(() => listener.close());

  const blocked = startBackend(t, dataDir, (listener.address() as AddressInfo).port);
  const result = await blocked.exit;
  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /EADDRINUSE/);
  assert.equal(await fs.readFile(pendingWrite, 'utf8'), 'partial');

  const retry = startBackend(t, dataDir, 0);
  await retry.waitReady();
  assert.equal(await fs.stat(pendingWrite).catch(error => error.code), 'ENOENT');
  requestShutdown(retry.child, token);
  assert.equal((await retry.exit).code, 0);
});

test('only the owning desktop can request graceful server shutdown over the private channel', { timeout: 15_000 }, async t => {
  const child = startBackend(t, await makeTempDir(t), 0);
  await child.waitReady();
  requestShutdown(child.child, 'b'.repeat(64));
  assert.equal(await Promise.race([child.exit, delay(200, 'alive')]), 'alive');
  requestShutdown(child.child, token);
  const result = await child.exit;
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /\[shutdown\] 排空完成/);
});

test('desktop quit closes a human-controlled browser before persisting its terminal record', { timeout: 15_000 }, async t => {
  const dataDir = await makeTempDir(t);
  const { createDesktopBrowserBridge, createDesktopBrowserBridgeServer } = desktopRequire('../../../electron/desktop-browser-bridge.cjs');
  const { createDesktopBrowserEndpoint } = desktopRequire('../../../electron/desktop-browser-endpoint.cjs');
  const address = createDesktopBrowserEndpoint();
  const closed: string[] = [];
  const snapshot = { url: 'https://example.test/', title: 'Fixture', text: '', targets: [], pageStatus: 'ready' };
  const bridge = createDesktopBrowserBridge({ token, registry: {
    create() {}, inspect: () => snapshot, screenshot: () => snapshot, setInputEnabled() {},
    close: (id: string) => closed.push(id),
  } });
  const bridgeServer = createDesktopBrowserBridgeServer({ ...address, bridge });
  await bridgeServer.listen();
  t.after(() => bridgeServer.close());

  const backend = startBackend(t, dataDir, 0, address.endpoint);
  const port = await backend.waitReady();
  const ca = await fs.readFile(path.join(dataDir, 'transport', 'localhost-cert.pem'));
  const opened = await postLocal(port, ca, '/api/tools/observations/browser', {
    scope: 'conversation', ownerId: 'fixture', url: snapshot.url,
  });
  const body = await readResponse(opened);
  assert.equal(opened.statusCode, 200, body);
  const { id } = JSON.parse(body);
  const controlled = await postLocal(port, ca, `/api/tools/observations/${id}/control?scope=conversation&ownerId=fixture`, { control: 'human' });
  assert.equal(controlled.statusCode, 204, await readResponse(controlled));
  assert.equal(await shutdownOwnedServer(backend.child, token), 'exited');
  const result = await backend.exit;
  assert.equal(result.code, 0, result.output);
  assert.deepEqual(closed, [id]);
  const observations = JSON.parse(await fs.readFile(path.join(dataDir, 'runtime', 'execution-observations.json'), 'utf8'));
  assert.equal(observations[0].id, id);
  assert.equal(observations[0].status, 'cancelled');
});

test('the owned server drains a live Monsoon turn before the desktop quit can finish', { timeout: 20_000 }, async t => {
  const dataDir = await makeTempDir(t);
  let notifyModelStarted!: () => void;
  const modelStarted = new Promise<void>(resolve => { notifyModelStarted = resolve; });
  const provider = createHttpServer((req, reply) => {
    req.resume();
    reply.writeHead(200, { 'Content-Type': 'text/event-stream' });
    reply.write(': model working\n\n');
    notifyModelStarted();
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  t.after(() => { provider.closeAllConnections(); provider.close(); });
  const providerPort = (provider.address() as AddressInfo).port;
  const registry = agentRegistryFile(dataDir);
  await fs.mkdir(path.dirname(registry), { recursive: true });
  await fs.writeFile(registry, JSON.stringify({ agent: { model: 'fixture:model', config: { toolMode: 'selected' } } }));
  await fs.writeFile(providersFile(dataDir), JSON.stringify({ providers: [{
    id: 'fixture', baseUrl: `http://127.0.0.1:${providerPort}/v1`, models: ['model'],
  }] }));

  const backend = startBackend(t, dataDir, 0);
  const port = await backend.waitReady();
  const ca = await fs.readFile(path.join(dataDir, 'transport', 'localhost-cert.pem'));
  const timestamp = new Date().toISOString();
  const session = await postLocal(port, ca, '/api/conversation/sessions', {
    id: 'fixture-session', agentId: 'agent', agentName: 'Fixture', title: 'Fixture',
    model: 'fixture:model', systemPrompt: '', messages: [], createdAt: timestamp, updatedAt: timestamp,
  });
  assert.equal(session.statusCode, 201, await readResponse(session));
  const stream = await postLocal(port, ca, '/api/conversation/chat', {
    agentId: 'agent', sessionId: 'fixture-session', inputRunId: 'fixture-run',
    messages: [{ role: 'user', content: 'Wait for a reply that this provider never finishes.' }],
  });
  if (stream.statusCode !== 200) assert.fail(await readResponse(stream));
  t.after(() => stream.destroy());
  stream.resume();
  await modelStarted;
  const runs = monsoonRunsDir(dataDir);
  const [runFile] = await fs.readdir(runs);
  const status = async () => JSON.parse(await fs.readFile(path.join(runs, runFile), 'utf8')).status;
  assert.equal(await status(), 'running');

  assert.equal(await shutdownOwnedServer(backend.child, token), 'exited');
  const result = await backend.exit;
  assert.equal(result.code, 0, result.output);
  assert.equal(await status(), 'aborted');
});

function postLocal(port: number, ca: Buffer, url: string, input: unknown): Promise<import('node:http').IncomingMessage> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: url, method: 'POST', ca,
      headers: { 'Content-Type': 'application/json' } }, resolve);
    req.on('error', reject);
    req.end(JSON.stringify(input));
  });
}

async function readResponse(response: import('node:http').IncomingMessage): Promise<string> {
  let content = '';
  for await (const part of response) content += part;
  return content;
}

async function makeTempDir(t: TestContext): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-server-lifecycle-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}

function startBackend(t: TestContext, dataDir: string, port: number, desktopBridge?: string) {
  const child = spawn(process.execPath, ['--import', import.meta.resolve('tsx'), entry], {
    env: { ...process.env, PORT: String(port), FOURTORM_DATA_DIR: dataDir, FOURTORM_HOST: '127.0.0.1',
      FOURTORM_DESKTOP_SHUTDOWN_TOKEN: token, FOURTORM_ACCESS_TOKEN: undefined, FOURTORM_ACCESS_TOKEN_FILE: undefined,
      FOURTORM_TLS_KEY_FILE: '', FOURTORM_TLS_CERT_FILE: '', FOURTORM_TLS_SERVERNAME: 'localhost',
      FOURTORM_PUBLIC_ORIGIN: undefined, FOURTORM_DESKTOP_BRIDGE: desktopBridge,
      FOURTORM_DESKTOP_BROWSER_TOKEN: desktopBridge ? token : undefined, TOOL_BRIDGE_URL: '', SERVE_STATIC: '' },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
  });
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  let output = '';
  let ready = false;
  const readyMessage = new Promise<number>(resolve => child.stdout.on('data', text => {
    output += text;
    const listening = /4torm HTTPS\/2 server listening on :(\d+)\r?\n/.exec(output);
    if (!ready && listening) { ready = true; resolve(Number(listening[1])); }
  }));
  child.stderr.on('data', text => { output += text; });
  const exit = new Promise<{code: number | null; output: string}>(resolve => child.once('close', code => resolve({ code, output })));
  t.signal.addEventListener('abort', () => { child.kill('SIGKILL'); }, { once: true });
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await exit; });
  return { child, exit, waitReady: () => Promise.race([
    readyMessage,
    exit.then(result => { throw new Error(`Backend exited before readiness (${result.code})\n${result.output}`); }),
  ]) };
}

function requestShutdown(child: ChildProcess, supplied: string): void {
  child.send({ type: '4torm:shutdown', token: supplied });
}
