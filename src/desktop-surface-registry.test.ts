import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { createSurfaceRegistry } = require('../electron/surface-registry.cjs') as {
  createSurfaceRegistry(deps: {
    WebContentsView: new (options: unknown) => unknown;
    getWindow: () => unknown;
    createStagingWindow?: (size: { width: number; height: number }) => unknown;
    captureTimeoutMs?: number;
  }): {
    create(id: string, url: string): Promise<void>;
    navigate(id: string, url: string): Promise<{ text: string; pageStatus: string }>;
    inspect(id: string): Promise<{ pageStatus: string; generation: number; title: string; url: string; text: string; targets: unknown[] }>;
    screenshot(id: string): Promise<{ frame: Buffer; frameFresh: boolean; generation: number }>;
    interact(id: string, input: unknown): Promise<{ frame: Buffer; title: string; url: string; text: string; targets: unknown[] }>;
    drainEvents(id: string): Promise<Array<{ source: string; type: string; detail?: string }>>;
    show(id: string, bounds: unknown, leaseId?: string): boolean;
    setInputEnabled(id: string, enabled: boolean): void;
    hide(id: string, leaseId?: string): void;
    detachAll(): void;
    dispose(): void;
    close(id: string): void;
  };
};

function mockWebContents<T extends { loadURL(url: string): Promise<void>; executeJavaScript(script?: string): Promise<unknown> }>(methods: T) {
  return Object.assign(new EventEmitter(), methods, {
    mainFrame: { executeJavaScript: methods.executeJavaScript },
    async loadURL(this: EventEmitter, url: string) {
      const canonical = new URL(url).href;
      this.emit('did-start-navigation', { isMainFrame: true, url: canonical });
      await methods.loadURL(url);
      this.emit('did-navigate', {}, canonical);
      this.emit('dom-ready');
    },
  });
}

function createRegistry() {
  let currentUrl = 'https://example.test';
  let windowOpenHandler: ((details: { url: string }) => { action: string }) | undefined;
  const views: Array<{ options: unknown; webContents: { loadURL(url: string): Promise<void>; close(): void; setWindowOpenHandler(handler: (details: { url: string }) => { action: string }): void; setIgnoreMouseEvents(enabled: boolean): void; emit(event: string, ...args: unknown[]): boolean; capturePage(): Promise<{ toPNG(): Buffer }>; executeJavaScript(script?: string): Promise<unknown>; getTitle(): string; getURL(): string }; setBounds(bounds: unknown): void }> = [];
  const attached: unknown[] = [];
  const removed: unknown[] = [];
  const closed: unknown[] = [];
  const ignoredMouseEvents: boolean[] = [];
  const inputHandlers: Array<(input: { preventDefault(): void }) => void> = [];
  const registry = createSurfaceRegistry({
    WebContentsView: class {
      webContents = mockWebContents({
        loadURL: async (url: string) => { currentUrl = url; },
        close: () => { closed.push(this); },
        setWindowOpenHandler: (handler: (details: { url: string }) => { action: string }) => { windowOpenHandler = handler; },
        setIgnoreMouseEvents: (enabled: boolean) => ignoredMouseEvents.push(enabled),
        capturePage: async () => ({ toPNG: () => Buffer.from('frame') }),
        executeJavaScript: async (script?: string) => {
          if (script?.includes('const input =')) windowOpenHandler?.({ url: 'https://popup.example.test' });
          if (script?.includes('const events =')) return [];
          if (script?.includes('document.createTreeWalker')) return { text: 'Surface content', targets: [{ id: 'target-0-1234567890', index: 0, role: 'button', name: 'Continue', visible: true, enabled: true }] };
          return undefined;
        },
        getTitle: () => 'Surface title',
        getURL: () => currentUrl,
      });
      constructor(public readonly options: unknown) {
        views.push(this);
        inputHandlers.push(input => { this.webContents.emit('before-input-event', input); });
      }
      setBounds() {}
    },
    getWindow: () => ({ contentView: { addChildView: (view: unknown) => attached.push(view), removeChildView: (view: unknown) => removed.push(view) } }),
  });
  return { registry, views, attached, removed, closed, ignoredMouseEvents, inputHandlers };
}

test('desktop recovery detaches native views without closing their browser executions', async () => {
  const { registry, attached, removed, closed } = createRegistry();
  await registry.create('exec-a', 'https://example.test');
  await registry.create('exec-b', 'https://example.test');
  registry.show('exec-a', { x: 0, y: 0, width: 640, height: 480 }, 'old-view');
  registry.show('exec-b', { x: 0, y: 0, width: 640, height: 480 }, 'other-view');

  registry.detachAll();
  registry.detachAll();

  assert.equal(removed.length, 2, 'detaching is idempotent');
  assert.equal(closed.length, 0, 'backend-owned browsers must remain usable');
  assert.equal((await registry.inspect('exec-a')).title, 'Surface title');
  registry.show('exec-a', { x: 0, y: 0, width: 640, height: 480 }, 'new-view');
  assert.equal(attached.length, 3, 'the recovered UI can attach the existing browser again');
  registry.hide('exec-a', 'old-view');
  assert.equal(removed.length, 2, 'cleanup from the old renderer cannot hide the new view');
  registry.hide('exec-a', 'new-view');
  assert.equal(removed.length, 3);
  registry.close('exec-a');
  assert.equal(closed.length, 1, 'explicit execution close still owns browser destruction');
});

test('disposing the backend generation closes browsers that are still opening', async () => {
  const entered = Promise.withResolvers<void>();
  const ready = Promise.withResolvers<void>();
  let closed = 0;
  const registry = createSurfaceRegistry({ WebContentsView: class {
    webContents = mockWebContents({ loadURL: async () => { entered.resolve(); await ready.promise; },
      async executeJavaScript() {}, setWindowOpenHandler() {}, close() { closed++; } });
    setBounds() {}
  }, getWindow: () => null });
  const opening = registry.create('opening', 'https://example.test/');
  const rejected = assert.rejects(opening, /surface no longer exists/);
  await entered.promise;
  registry.dispose();
  assert.equal(closed, 1);
  ready.resolve();
  await rejected;
  await assert.rejects(registry.inspect('opening'), /surface not found/);
  assert.equal(closed, 1);
});

test('desktop registry creates an isolated and unprivileged web surface', async () => {
  const { registry, views } = createRegistry();

  await registry.create('exec-a', 'https://example.test');

  assert.deepEqual(views[0]?.options, {
    webPreferences: { partition: '4torm-browser-exec-a', nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
});

test('desktop registry attaches a created surface only when it is shown', async () => {
  const { registry, attached } = createRegistry();
  await registry.create('exec-a', 'https://example.test');

  registry.show('exec-a', { x: 10, y: 10, width: 500, height: 400 });

  assert.equal(attached.length, 1);
});

test('desktop registry ignores a late hide from an older view lease', async () => {
  const { registry, removed } = createRegistry();
  await registry.create('exec-a', 'https://example.test');

  registry.show('exec-a', { x: 10, y: 10, width: 500, height: 400 }, 'first-view');
  registry.show('exec-a', { x: 10, y: 10, width: 500, height: 400 }, 'second-view');
  registry.hide('exec-a', 'first-view');

  assert.equal(removed.length, 0);
  registry.hide('exec-a', 'second-view');
  assert.equal(removed.length, 1);
});

test('desktop registry gates native input while the agent controls the surface', async () => {
  const { registry, ignoredMouseEvents } = createRegistry();
  await registry.create('exec-a', 'https://example.test');

  registry.setInputEnabled('exec-a', false);
  registry.setInputEnabled('exec-a', true);

  assert.deepEqual(ignoredMouseEvents, [true, false]);
});

test('desktop registry blocks human keyboard input until control is transferred', async () => {
  const { registry, inputHandlers } = createRegistry();
  await registry.create('exec-a', 'https://example.test');

  registry.show('exec-a', { x: 0, y: 0, width: 640, height: 480 });
  let prevented = 0;
  inputHandlers[0]?.({ preventDefault: () => { prevented += 1; } });
  registry.setInputEnabled('exec-a', true);
  inputHandlers[0]?.({ preventDefault: () => { prevented += 1; } });

  assert.equal(prevented, 1);
});

test('desktop registry exposes the actual web contents as a browser capture', async () => {
  const { registry } = createRegistry();
  await registry.create('exec-a', 'https://example.test');

  const capture = await registry.inspect('exec-a');

  assert.deepEqual(capture, {
    generation: 2, pageStatus: 'ready', title: 'Surface title', url: 'https://example.test', text: 'Surface content', targets: [{ id: 'target-0-1234567890', index: 0, role: 'button', name: 'Continue', visible: true, enabled: true }],
  });
});

test('desktop registry invalidates the previous document during a same-URL reload and allows reopen after a crash', async () => {
  const { registry, views } = createRegistry();
  const url = 'https://example.test';
  await registry.create('exec-a', url);
  await registry.inspect('exec-a');
  const { webContents } = views[0];
  webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, url });

  const loading = await registry.inspect('exec-a');
  assert.equal(loading.pageStatus, 'loading');
  assert.deepEqual(loading.targets, []);
  assert.equal(Object.hasOwn(loading, 'frame'), false);
  await assert.rejects(registry.interact('exec-a', { action: 'click_at', x: 10, y: 10 }), /inspect before interacting/);
  assert.deepEqual(await registry.drainEvents('exec-a'), [{ source: 'page', type: 'navigation', detail: url }]);

  webContents.emit('did-fail-load', {}, -324, 'ERR_EMPTY_RESPONSE', url, true);
  webContents.emit('dom-ready');
  assert.equal((await registry.inspect('exec-a')).pageStatus, 'failed', 'Chromium’s error page is not a successful reload');
  webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, url });
  webContents.emit('did-navigate');
  webContents.emit('dom-ready');
  await assert.rejects(registry.interact('exec-a', { action: 'click_at', x: 10, y: 10 }), /inspect before interacting/);
  assert.equal((await registry.inspect('exec-a')).pageStatus, 'ready');

  webContents.emit('render-process-gone');
  const crashed = await registry.inspect('exec-a');
  assert.equal(crashed.pageStatus, 'crashed');
  assert.equal(Object.hasOwn(crashed, 'frame'), false);
  assert.equal((await registry.navigate('exec-a', url)).pageStatus, 'ready');
});

test('desktop inspection stays available when the renderer cannot capture a frame', async () => {
  const { registry, views } = createRegistry();
  await registry.create('exec-a', 'https://example.test');
  const contents = views[0].webContents;
  contents.capturePage = async () => { throw new Error('gpu process crashed'); };
  await assert.rejects(registry.screenshot('exec-a'), /gpu process crashed/);
  assert.equal((await registry.inspect('exec-a')).text, 'Surface content');
});

test('an attached view refuses a narrow panel and remounts without creating a new document', async () => {
  const { registry, views, removed } = createRegistry();
  await registry.create('exec-a', 'https://example.test');
  assert.equal(registry.show('exec-a', { x: 0, y: 0, width: 640, height: 480 }, 'lease'), true);
  const before = await registry.inspect('exec-a');
  assert.equal(registry.show('exec-a', { x: 0, y: 0, width: 30, height: 480 }, 'lease'), false);
  assert.equal(removed.length, 1);
  assert.equal(registry.show('exec-a', { x: 0, y: 0, width: 640, height: 480 }, 'lease'), true);
  assert.equal(views.length, 1);
  assert.equal((await registry.inspect('exec-a')).generation, before.generation);
});

test('desktop registry stages hidden views and falls back to CDP screenshot for fresh frames', async () => {
  const events: string[] = [];
  let debuggerAttached = false;
  let stagingDestroyed = false;
  const registry = createSurfaceRegistry({
    WebContentsView: class {
      webContents = mockWebContents({
        loadURL: async () => { events.push('load'); },
        close: () => { events.push('close-view'); },
        setWindowOpenHandler: () => undefined,
        setIgnoreMouseEvents: () => undefined,
        capturePage: async () => { throw new Error('Current display surface not available for capture'); },
        debugger: {
          isAttached: () => debuggerAttached,
          attach: () => { debuggerAttached = true; events.push('cdp-attach'); },
          detach: () => { debuggerAttached = false; events.push('cdp-detach'); },
          sendCommand: async (method: string) => {
            events.push(`cdp:${method}`);
            return { data: Buffer.from('cdp-png-frame').toString('base64') };
          },
        },
        executeJavaScript: async (script?: string) => script?.includes('document.createTreeWalker')
          ? { text: 'Staged SVG', targets: [] }
          : undefined,
        getTitle: () => 'banner-dark.svg',
        getURL: () => 'http://127.0.0.1/banner-dark.svg',
      });
      setBounds(bounds: { width: number; height: number }) { events.push(`bounds:${bounds.width}x${bounds.height}`); }
    },
    getWindow: () => ({
      contentView: {
        addChildView: () => { events.push('main-add'); },
        removeChildView: () => { events.push('main-remove'); },
      },
    }),
    createStagingWindow: () => {
      events.push('staging-create');
      return {
        contentView: {
          addChildView: () => { events.push('staging-add'); },
          removeChildView: () => { events.push('staging-remove'); },
        },
        isDestroyed: () => stagingDestroyed,
        destroy: () => { stagingDestroyed = true; events.push('staging-destroy'); },
      };
    },
  });

  await registry.create('exec-a', 'http://127.0.0.1/banner-dark.svg');
  const capture = await registry.screenshot('exec-a');

  assert.deepEqual(capture.frame, Buffer.from('cdp-png-frame'));
  assert.equal(capture.frameFresh, true);
  assert.equal(debuggerAttached, false, 'debugger must detach after capturing');

  registry.show('exec-a', { x: 10, y: 20, width: 640, height: 480 }, 'lease-1');
  registry.hide('exec-a', 'lease-1');
  registry.close('exec-a');

  assert.equal(stagingDestroyed, true, 'staging host is destroyed when the last surface closes');
  assert.deepEqual(events, [
    'staging-create', 'staging-add', 'bounds:1280x800', 'load',
    'cdp-attach', 'cdp:Page.captureScreenshot', 'cdp-detach',
    'staging-remove', 'main-add', 'bounds:640x480',
    'main-remove', 'staging-add', 'bounds:640x480',
    'staging-remove', 'close-view', 'staging-destroy',
  ]);
});

test('desktop registry clears agent state when a popup navigation stalls', async () => {
  let loads = 0;
  let windowOpenHandler: ((details: { url: string }) => { action: string }) | undefined;
  const registry = createSurfaceRegistry({
    captureTimeoutMs: 20,
    WebContentsView: class {
      webContents = mockWebContents({
        loadURL: async () => {
          loads += 1;
          if (loads > 1) return new Promise(() => undefined);
        },
        close: () => undefined,
        setWindowOpenHandler: (handler: (details: { url: string }) => { action: string }) => { windowOpenHandler = handler; },
        setIgnoreMouseEvents: () => undefined,
        capturePage: async () => ({ toPNG: () => Buffer.from('frame') }),
        executeJavaScript: async (script?: string) => {
          if (script?.includes('const input =')) windowOpenHandler?.({ url: 'https://popup.example.test' });
          if (script?.includes('document.createTreeWalker')) return { text: 'still responsive', targets: [] };
          if (script?.includes('const events =')) return [];
          return undefined;
        },
        getTitle: () => 'Surface title',
        getURL: () => 'https://example.test',
      });
      setBounds() {}
    },
    getWindow: () => undefined,
  });
  await registry.create('exec-a', 'https://example.test');

  await registry.inspect('exec-a');
  await assert.rejects(
    registry.interact('exec-a', { action: 'click', targetId: 'target-0-1234567890' }),
    /desktop browser navigation timed out/,
  );
  const interrupted = await registry.inspect('exec-a');
  assert.equal(interrupted.pageStatus, 'failed');
  assert.equal(interrupted.text, '');
});

test('desktop registry loads an agent popup into its existing surface', async () => {
  const { registry } = createRegistry();
  await registry.create('exec-a', 'https://example.test');

  await registry.inspect('exec-a');
  const capture = await registry.interact('exec-a', { action: 'click', targetId: 'target-0-1234567890' });

  assert.equal(capture.url, 'https://popup.example.test');
  assert.deepEqual(await registry.drainEvents('exec-a'), [
    { source: 'agent', type: 'navigation', detail: 'https://popup.example.test/' },
  ]);
});

test('desktop registry rejects unknown surfaces and closes attached content', async () => {
  const { registry, views, removed } = createRegistry();
  await registry.create('exec-a', 'https://example.test');
  registry.show('exec-a', { x: 0, y: 0, width: 640, height: 480 });

  assert.throws(() => registry.show('missing', { x: 0, y: 0, width: 640, height: 480 }), /surface not found/);
  registry.close('exec-a');
  registry.hide('exec-a');
  registry.close('exec-a');

  assert.equal(removed.length, 1);
  assert.equal(views.length, 1);
});

test('desktop bridge exposes bounded surface controls while the main process validates the caller', () => {
  const main = fs.readFileSync('electron/main.cjs', 'utf8');
  const registrySource = fs.readFileSync('electron/surface-registry.cjs', 'utf8');
  const preload = fs.readFileSync('electron/preload.cjs', 'utf8');

  assert.match(main, /ipcMain\.handle\('execution-surface:show'/);
  assert.match(main, /event\.sender !== mainWindow\?\.webContents/);
  assert.match(main, /executionSurfaceRegistry\.dispose\(\)/);
  assert.doesNotMatch(main, /execution-surface:set-input-enabled/);
  assert.match(main, /startDesktopBrowserBridge\(\)/);
  assert.match(main, /app\.requestSingleInstanceLock\(\)/);
  assert.match(main, /FOURTORM_DESKTOP_BRIDGE/);
  assert.match(main, /spawn\(nodeRuntime, \['--import', tsxLoader, 'src\/index\.ts'\]/);
  assert.match(main, /shell:\s*false/);
  assert.match(registrySource, /before-mouse-event/);
  assert.match(main, /FOURTORM_DESKTOP_BRIDGE/);
  assert.match(main, /FOURTORM_DESKTOP_BROWSER_TOKEN/);
  assert.match(preload, /executionSurface:\s*\{/);
  assert.match(preload, /execution-surface:show/);
  assert.doesNotMatch(preload, /execution-surface:set-input-enabled/);
  assert.doesNotMatch(preload, /execution-surface:create/);
  assert.doesNotMatch(preload, /FOURTORM_DESKTOP_BROWSER_TOKEN/);
});

test('native observation mounts the real surface for both control modes', () => {
  const view = fs.readFileSync('src/components/chat/NativeObservationView.tsx', 'utf8');
  const viewport = fs.readFileSync('src/components/chat/ExecutionSurfaceViewport.tsx', 'utf8');
  const observationHook = fs.readFileSync('src/components/chat/useVisualObservation.ts', 'utf8');

  assert.match(view, /presentation !== 'hidden'/);
  assert.match(view, /presentation !== 'external-visible'/);
  assert.doesNotMatch(view, /setInputEnabled/);
  assert.match(view, /!surfaceReady && frame/);
  assert.match(view, /const desktopSurface = getDesktopExecutionSurface\(\)/);
  assert.match(viewport, /shouldUseNativeExecutionSurface\(item, Boolean\(getDesktopExecutionSurface\(\)\)\)/);
  assert.match(view, /useVisualObservation/);
  assert.match(view, /refreshActiveObservation: true/);
  assert.match(view, /isActiveObservationStatus\(currentItem\.status\)/);
  assert.match(observationHook, /readVisualObservation/);
  assert.match(observationHook, /requestVisualObservationRefresh/);
  assert.match(view, /surfaceReady/);
  assert.match(view, /surfacePhase/);
  assert.match(view, /t\('chat\.execution\.opening'\)/);
  assert.match(view, /t\('chat\.execution\.openingBrowser'\)/);
  assert.match(view, /<div ref={stageRef} style={stage}>/);
  assert.doesNotMatch(view, /error \? <div style={errorStyle}>/);
  assert.match(view, /isTransientSurfaceError/);
  assert.match(observationHook, /MAX_READ_FAILURES = 3/);
  assert.match(view, /rect\.width < 360 \|\| rect\.height < 200/);
  assert.doesNotMatch(view, /nativeSurface, revision/);
  assert.doesNotMatch(view, /humanControlled \? null : <img/);
});
