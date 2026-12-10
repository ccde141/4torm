import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import { get } from 'node:https';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('compiled backend serves HTTPS and drains without a TypeScript loader', { timeout: 20_000 }, async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-compiled-start-'));
  const token = randomBytes(32).toString('hex');
  const child = spawn(process.execPath, [fileURLToPath(new URL('../dist/index.js', import.meta.url))], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: { ...process.env, NODE_OPTIONS: undefined, NODE_ENV: 'production', PORT: '0', FOURTORM_DATA_DIR: dataDir,
      FOURTORM_HOST: '127.0.0.1', FOURTORM_ACCESS_TOKEN: undefined, FOURTORM_ACCESS_TOKEN_FILE: undefined,
      FOURTORM_PUBLIC_ORIGIN: undefined, FOURTORM_TLS_KEY_FILE: undefined, FOURTORM_TLS_CERT_FILE: undefined,
      FOURTORM_TLS_SERVERNAME: 'localhost', FOURTORM_DESKTOP_BRIDGE: undefined, FOURTORM_DESKTOP_BROWSER_TOKEN: undefined,
      FOURTORM_DESKTOP_SHUTDOWN_TOKEN: token, TOOL_BRIDGE_URL: undefined },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true,
  });
  const exit = once(child, 'close');
  t.signal.addEventListener('abort', () => child.kill('SIGKILL'), { once: true });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exit;
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  let output = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { output += chunk; });
  const ready = new Promise(resolve => child.stdout.setEncoding('utf8').on('data', chunk => {
    output += chunk;
    const match = /4torm HTTPS\/2 server listening on :(\d+)\r?\n/.exec(output);
    if (match) resolve(Number(match[1]));
  }));
  const port = await Promise.race([ready, exit.then(([code]) => { throw new Error(`Compiled backend exited (${code})\n${output}`); })]);
  const ca = await fs.readFile(path.join(dataDir, 'transport', 'localhost-cert.pem'));
  async function request(route) {
    const response = await new Promise((resolve, reject) => {
      get({ host: '127.0.0.1', port, path: route, ca, signal: t.signal }, resolve).once('error', reject);
    });
    assert.equal(response.statusCode, 200);
    let body = '';
    for await (const chunk of response) body += chunk;
    return body;
  }
  assert.equal(JSON.parse(await request('/api/health')).status, 'ok');
  if (process.env.SERVE_STATIC === '1') {
    assert.match(await request('/'), /<div id="root">/);
    assert.match(await request('/docs/'), /<!DOCTYPE html>/i);
  }
  child.send({ type: '4torm:shutdown', token });
  assert.equal((await exit)[0], 0, output);
  assert.match(output, /\[shutdown\] 排空完成/);
});
