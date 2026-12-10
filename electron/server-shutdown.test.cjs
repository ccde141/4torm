const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { shutdownOwnedServer } = require('./server-shutdown.cjs');

function fakeChild() {
  const child = new EventEmitter();
  const signals = [];
  const messages = [];
  return Object.assign(child, {
    signals, messages, connected: true, exitCode: null, signalCode: null,
    send(message, callback) { messages.push(message); callback(null); },
    kill(signal) { signals.push(signal); return true; },
    finish(code, signal = null) { child.exitCode = code; child.signalCode = signal; child.emit('exit', code, signal); },
  });
}

test('the owned child is asked to drain and the desktop waits for its actual exit', async () => {
  const child = fakeChild();
  let finished = false;
  const stopping = shutdownOwnedServer(child, 'private-token', { graceMs: 1000 }).then(result => {
    finished = true;
    return result;
  });
  await Promise.resolve();
  assert.deepEqual(child.messages, [{ type: '4torm:shutdown', token: 'private-token' }]);
  assert.equal(finished, false);
  assert.deepEqual(child.signals, []);
  child.finish(0);
  assert.equal(await stopping, 'exited');
  assert.equal(child.listenerCount('exit'), 0);
});

test('an unresponsive owned child gets a single force-only fallback after its drain window', async () => {
  const child = fakeChild();
  let signalWhenForced;
  child.kill = signal => { signalWhenForced = signal; return true; };
  const result = await shutdownOwnedServer(child, 'private-token', { graceMs: 5, forceWaitMs: 5 });
  assert.equal(result, 'unconfirmed');
  assert.equal(signalWhenForced, 'SIGKILL');
  assert.equal(child.listenerCount('exit'), 0);
});

test('an exited or unowned backend receives no message or signal', async () => {
  const child = fakeChild();
  child.finish(0);
  assert.equal(await shutdownOwnedServer(child, 'private-token'), 'exited');
  assert.equal(await shutdownOwnedServer(null, undefined), 'exited');
  assert.deepEqual(child.messages, []);
  assert.deepEqual(child.signals, []);
});

test('unexpected backend exit revokes the old native views before recovery can start', async () => {
  const fixture = desktopFixture();
  await fixture.startServer();
  fixture.children[0].finish(1);
  assert.deepEqual(fixture.events, ['listen', 'spawn', 'revoke', 'dispose']);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(fixture.events, ['listen', 'spawn', 'revoke', 'dispose', 'recover']);
  await fixture.startServer();
  assert.equal(fixture.credentials.length, 2);
  assert.notEqual(fixture.credentials[0].endpoint, fixture.credentials[1].endpoint);
  assert.notEqual(fixture.credentials[0].token, fixture.credentials[1].token);
});

test('quitting while the desktop bridge is binding closes it without spawning a backend', async () => {
  const binding = Promise.withResolvers();
  const fixture = desktopFixture(() => binding.promise);
  const starting = fixture.startServer();
  fixture.app.quit();
  assert.deepEqual(fixture.events, ['listen', 'recovery-stop', 'detach']);
  binding.resolve();
  await starting;
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(fixture.events, ['listen', 'recovery-stop', 'detach', 'revoke', 'dispose', 'quit']);
  assert.deepEqual(fixture.children, []);
});

function desktopFixture(listen = async () => {}) {
  const events = [];
  const children = [];
  const credentials = [];
  const app = Object.assign(new EventEmitter(), {
    isPackaged: false, setName() {}, setAppUserModelId() {}, requestSingleInstanceLock: () => true,
    whenReady: () => ({ then() {} }), quit() {
      let deferred = false;
      app.emit('before-quit', { preventDefault() { deferred = true; } });
      if (!deferred) events.push('quit');
    },
  });
  const mocks = {
    electron: { app, ipcMain: { handle() {} }, nativeImage: { createFromPath() {} } },
    './surface-registry.cjs': { createSurfaceRegistry: () => ({
      dispose: () => events.push('dispose'), detachAll: () => events.push('detach'),
    }) },
    './desktop-browser-bridge.cjs': {
      createDesktopBrowserBridge: ({ token }) => ({ token }),
      createDesktopBrowserBridgeServer: ({ bridge, endpoint }) => ({
        async listen() { credentials.push({ endpoint, token: bridge.token }); events.push('listen'); await listen(); },
        async close() { events.push('revoke'); },
      }),
    },
    './server-recovery.cjs': { createServerRecovery: () => ({
      stop() { events.push('recovery-stop'); }, async handleExit() { events.push('recover'); },
    }) },
    'node:child_process': { spawn() {
      const child = fakeChild();
      children.push(child);
      events.push('spawn');
      return child;
    } },
  };
  const fixtureRequire = Object.assign(name => mocks[name] ?? require(name), { resolve: require.resolve });
  const sandbox = { require: fixtureRequire, process: { env: {}, platform: 'win32', pid: process.pid, execPath: process.execPath },
    __dirname, console: { warn() {}, error() {} }, module: { exports: {} } };
  vm.runInNewContext(`${fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8')}\nmodule.exports = { startServer };`, sandbox);
  return { ...sandbox.module.exports, app, events, children, credentials };
}
