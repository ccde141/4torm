'use strict';

const STAGING_BOUNDS = { x: 0, y: 0, width: 1280, height: 800 };
const MIN_SURFACE_WIDTH = 360;
const MIN_SURFACE_HEIGHT = 200;

function createSurfaceRegistry({ WebContentsView, getWindow, createStagingWindow, captureTimeoutMs = 12_000 }) {
  const surfaces = new Map();
  let stagingWindow = null;

  function ensureStagingWindow() {
    if (typeof createStagingWindow !== 'function') return null;
    if (stagingWindow && !stagingWindow.isDestroyed?.()) return stagingWindow;
    stagingWindow = createStagingWindow({ width: STAGING_BOUNDS.width, height: STAGING_BOUNDS.height });
    return stagingWindow;
  }

  function stageSurface(surface) {
    if (surface.attached || surface.staged) return;
    const host = ensureStagingWindow();
    if (!host) return;
    host.contentView.addChildView(surface.view);
    setSurfaceBounds(surface, { ...STAGING_BOUNDS, ...surface.size, x: 0, y: 0 });
    surface.staged = true;
  }

  function unstageSurface(surface) {
    if (!surface.staged) return;
    if (stagingWindow && !stagingWindow.isDestroyed?.()) {
      stagingWindow.contentView.removeChildView(surface.view);
    }
    surface.staged = false;
  }

  function destroyStagingWindow() {
    if (!stagingWindow) return;
    const target = stagingWindow;
    stagingWindow = null;
    if (!target.isDestroyed?.()) target.destroy();
  }

  function detachFromMain(surface) {
    if (!surface.attached) return;
    const window = getWindow();
    if (window) window.contentView.removeChildView(surface.view);
    surface.attached = false;
    surface.leaseId = undefined;
  }

  return {
    async create(id, url) {
      if (surfaces.has(id)) throw new Error('surface already exists');
      assertUrl(url);
      const view = new WebContentsView({
        webPreferences: {
          partition: `4torm-browser-${id}`,
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          backgroundThrottling: false,
        },
      });
      const surface = { view, attached: false, staged: false, leaseId: undefined, inputEnabled: false,
        agentAction: true, events: [], pendingNavigation: undefined, documentRevision: 0,
        pageStatus: 'loading', observedDocument: undefined, size: undefined };
      surfaces.set(id, surface);
      try {
        configureRemoteContent(view.webContents, surface, captureTimeoutMs);
        stageSurface(surface);
        await navigateSurface(surface, url, captureTimeoutMs);
        if (surfaces.get(id) !== surface) throw new Error('surface no longer exists');
        surface.agentAction = false;
        surface.events.length = 0;
      } catch (error) {
        if (surfaces.get(id) === surface) this.close(id);
        throw error;
      }
    },
    show(id, bounds, leaseId) {
      const surface = requireSurface(surfaces, id);
      const window = getWindow();
      if (!window) throw new Error('desktop window is not available');
      const next = normalizeBounds(bounds);
      if (next.width < MIN_SURFACE_WIDTH || next.height < MIN_SURFACE_HEIGHT) {
        this.hide(id, leaseId);
        return false;
      }
      if (leaseId) surface.leaseId = leaseId;
      surface.view.webContents.setIgnoreMouseEvents?.(!surface.inputEnabled);
      if (!surface.attached) {
        unstageSurface(surface);
        window.contentView.addChildView(surface.view);
        surface.attached = true;
      }
      setSurfaceBounds(surface, next);
      return true;
    },
    setInputEnabled(id, enabled) {
      const surface = requireSurface(surfaces, id);
      if (enabled && surface.pendingInput) throw new Error('previous Agent input is still unsettled');
      surface.inputEnabled = Boolean(enabled);
      surface.view.webContents.setIgnoreMouseEvents?.(!surface.inputEnabled);
    },
    async inspect(id) {
      const surface = requireSurface(surfaces, id);
      return inspectSurface(surface, captureTimeoutMs);
    },
    async screenshot(id) {
      const surface = requireSurface(surfaces, id);
      const snapshot = await inspectSurface(surface, captureTimeoutMs);
      if (snapshot.pageStatus !== 'ready') return snapshot;
      const frame = await capturePageFrame(surface.view.webContents, captureTimeoutMs);
      if (!frame.length) throw new Error('could not capture a fresh browser screenshot');
      const after = await inspectSurface(surface, captureTimeoutMs);
      if (after.generation !== snapshot.generation || !sameViewport(snapshot.viewport, after.viewport)) {
        throw new Error('desktop browser changed during screenshot; inspect required');
      }
      return { ...after, frame, frameFresh: true };
    },
    async navigate(id, url) {
      assertUrl(url);
      const surface = requireSurface(surfaces, id);
      const contents = surface.view.webContents;
      await withAgentAction(contents, surface, async () => {
        await navigateSurface(surface, url, captureTimeoutMs);
      }, captureTimeoutMs, false);
      return inspectSurface(surface, captureTimeoutMs);
    },
    async interact(id, input) {
      const surface = requireSurface(surfaces, id);
      const contents = surface.view.webContents;
      if (surface.inputEnabled) throw new Error('desktop browser is under human control');
      assertObservedSurface(surface, input);
      await withAgentAction(contents, surface, async () => {
        if (input.viewport) {
          const viewport = await withTimeout(executeInPage(contents, VIEWPORT_SCRIPT), captureTimeoutMs, 'desktop browser viewport timed out');
          if (!sameViewport(input.viewport, viewport, input.action === 'click_at')) throw new Error('desktop browser viewport changed; inspect required');
        }
        assertObservedSurface(surface, input);
        if (input?.action === 'click_at' &&
          (!Number.isFinite(input.x) || !Number.isFinite(input.y) || input.x < 0 || input.y < 0 ||
           (input.viewport && (input.x >= input.viewport.width || input.y >= input.viewport.height)))) {
          throw new Error('browser click_at coordinates are outside the viewport');
        }
        if (input?.action === 'press' && !input.targetId) {
          const key = input.key;
          if (typeof key !== 'string' || !key) throw new Error('browser press requires key');
          const codes = { Backspace: 8, Tab: 9, Enter: 13, Escape: 27, ' ': 32, PageUp: 33, PageDown: 34,
            End: 35, Home: 36, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46 };
          const windowsVirtualKeyCode = Object.hasOwn(codes, key) ? codes[key] : key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0;
          const text = key === 'Enter' ? '\r' : key.length === 1 ? key : '';
          const code = key === ' ' ? 'Space' : key;
          await withDebugger(contents.debugger, async send => {
            const data = { key, code, windowsVirtualKeyCode };
            await send('Input.dispatchKeyEvent', { ...data, type: text ? 'keyDown' : 'rawKeyDown', text });
            await send('Input.dispatchKeyEvent', { ...data, type: 'keyUp' });
          }, captureTimeoutMs);
          return;
        }
        const pendingInput = executeInPage(contents, interactionScript(input));
        surface.pendingInput = pendingInput;
        const clear = () => { if (surface.pendingInput === pendingInput) surface.pendingInput = undefined; };
        void pendingInput.then(clear, clear);
        await withTimeout(pendingInput, captureTimeoutMs, 'desktop browser interaction timed out');
      }, captureTimeoutMs);
      return inspectSurface(surface, captureTimeoutMs);
    },
    async wait(id, ms) {
      if (!Number.isInteger(ms) || ms < 1 || ms > 10_000) throw new Error('desktop browser wait accepts 1-10000 milliseconds');
      await new Promise(resolve => setTimeout(resolve, ms));
      return inspectSurface(requireSurface(surfaces, id), captureTimeoutMs);
    },
    async drainEvents(id) {
      const surface = requireSurface(surfaces, id);
      const pageEvents = surface.pageStatus === 'ready'
        ? await readPageEvents(surface.view.webContents, Math.min(1_000, captureTimeoutMs)) : [];
      const events = [...surface.events, ...pageEvents];
      surface.events.length = 0;
      return events;
    },
    hide(id, leaseId) {
      const surface = surfaces.get(id);
      if (!surface) return;
      if (leaseId && surface.leaseId && surface.leaseId !== leaseId) return;
      if (!surface.attached) return;
      detachFromMain(surface);
      stageSurface(surface);
    },
    detachAll() {
      for (const id of surfaces.keys()) this.hide(id);
    },
    close(id) {
      const surface = surfaces.get(id);
      if (!surface) return;
      surface.inputEnabled = false;
      detachFromMain(surface);
      unstageSurface(surface);
      surfaces.delete(id);
      if (!surface.view.webContents.isDestroyed?.()) surface.view.webContents.close();
      if (surfaces.size === 0) destroyStagingWindow();
    },
    dispose() {
      for (const id of [...surfaces.keys()]) this.close(id);
      destroyStagingWindow();
    },
  };
}
function configureRemoteContent(contents, surface, timeoutMs) {
  contents.setWindowOpenHandler(({ url }) => {
    const source = surface.agentAction ? 'agent' : 'human';
    if (!isAllowedUrl(url)) {
      surface.events.push({ source, type: 'navigation', detail: `popup_blocked:${url}` });
      return { action: 'deny' };
    }
    const navigation = navigateSurface(surface, url, timeoutMs);
    surface.pendingNavigation = navigation;
    navigation.catch(() => undefined);
    if (source === 'human') {
      const clear = () => { if (surface.pendingNavigation === navigation) surface.pendingNavigation = undefined; };
      void navigation.then(clear, clear);
    }
    return { action: 'deny' };
  });
  contents.session?.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  contents.on?.('before-input-event', (event) => {
    if (!surface.inputEnabled || !surface.attached) event.preventDefault();
  });
  contents.on('before-mouse-event', event => {
    if (!surface.inputEnabled || !surface.attached) event.preventDefault();
  });
  contents.on?.('will-navigate', (event, url) => {
    if (!isAllowedUrl(url)) event.preventDefault();
  });
  contents.on('did-start-navigation', (event, url, isInPlace, isMainFrame) => {
    if (!(event.isMainFrame ?? isMainFrame)) return;
    if (!(event.isSameDocument ?? isInPlace)) invalidateDocument(surface, 'loading');
    const source = surface.agentAction ? 'agent' : surface.inputEnabled ? 'human' : 'page';
    surface.events.push({ source, type: 'navigation', detail: event.url ?? url });
  });
  contents.on('did-navigate', () => {
    surface.documentCommitted = true;
    if (surface.pageStatus === 'failed') surface.pageStatus = 'loading';
  });
  contents.on('dom-ready', () => {
    if (!surface.documentCommitted || surface.pageStatus === 'failed' || surface.pageStatus === 'crashed') return;
    surface.pageStatus = 'ready';
    // Each reload replaces the document and its event listeners.
    void executeInPage(contents, EVENT_MONITOR_SCRIPT).catch(() => undefined);
  });
  contents.on('render-process-gone', () => {
    invalidateDocument(surface, 'crashed');
    surface.events.push({ source: 'page', type: 'navigation', detail: 'renderer exited' });
  });
  contents.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => {
    if (isMainFrame && code !== -3 && surface.pageStatus === 'loading') {
      surface.pageStatus = 'failed';
      surface.events.push({ source: 'page', type: 'navigation', detail: 'navigation failed' });
    }
  });
}

function invalidateDocument(surface, status) {
  surface.documentRevision += 1;
  surface.documentCommitted = false;
  surface.pageStatus = status;
  surface.observedDocument = undefined;
}

function setSurfaceBounds(surface, bounds) {
  const { width, height } = bounds;
  if (surface.size?.width !== width || surface.size?.height !== height) {
    surface.size = { width, height };
    surface.documentRevision += 1;
    surface.observedDocument = undefined;
    surface.events.push({ source: 'page', type: 'mutation', detail: 'viewport changed' });
  }
  surface.view.setBounds(bounds);
}

async function navigateSurface(surface, url, timeoutMs) {
  const contents = surface.view.webContents;
  invalidateDocument(surface, 'loading');
  const requested = new URL(url).href;
  let destination, committed = false;
  const onStart = (event, next, _sameDocument, main) => {
    if (!(event.isMainFrame ?? main)) return;
    destination = (event.url ?? next) === requested ? requested : undefined;
    committed = false;
  };
  const onRedirect = (event, next, _sameDocument, main) => {
    if (destination && (event.isMainFrame ?? main)) destination = event.url ?? next;
  };
  const onCommit = (_event, committedUrl) => { committed = !!destination && destination === committedUrl; };
  let onReady, onFragment;
  const ready = new Promise(resolve => {
    onReady = () => { if (committed && surface.pageStatus === 'ready') resolve(); };
    onFragment = (_event, resolvedUrl, main) => { if (main && resolvedUrl === requested) resolve(); };
    contents.on('did-start-navigation', onStart);
    contents.on('did-redirect-navigation', onRedirect);
    contents.on('did-navigate', onCommit);
    contents.on('dom-ready', onReady);
    contents.on('did-navigate-in-page', onFragment);
  });
  try {
    // A previous load can emit did-finish-load during this navigation. Only the new document can resolve readiness.
    const failure = new Promise((_resolve, reject) => { void contents.loadURL(url).catch(reject); });
    await withTimeout(Promise.race([ready, failure]), timeoutMs, 'desktop browser navigation timed out');
    surface.pageStatus = 'ready';
  } catch (error) {
    if (surface.pageStatus === 'loading') surface.pageStatus = 'failed';
    throw error;
  } finally {
    contents.removeListener('did-start-navigation', onStart);
    contents.removeListener('did-redirect-navigation', onRedirect);
    contents.removeListener('did-navigate', onCommit);
    contents.removeListener('dom-ready', onReady);
    contents.removeListener('did-navigate-in-page', onFragment);
  }
}

function executeInPage(contents, script) {
  // WebContents.executeJavaScript waits until the entire page stops loading.
  return Promise.resolve().then(() => contents.mainFrame.executeJavaScript(script, true));
}

async function withAgentAction(contents, surface, action, timeoutMs, markPage = true) {
  const version = surface.documentRevision;
  surface.agentAction = true;
  try {
    if (markPage) await withTimeout(executeInPage(contents, "window.__4tormActionSource = 'agent'"), timeoutMs, 'desktop browser action marker timed out');
    await action();
    await new Promise(resolve => setImmediate(resolve));
    const navigation = surface.pendingNavigation;
    if (navigation) await navigation;
  } finally {
    surface.pendingNavigation = undefined;
    surface.agentAction = false;
    if (markPage && surface.documentRevision === version) {
      await withTimeout(executeInPage(contents, 'window.__4tormActionSource = undefined'), Math.min(timeoutMs, 1_000), 'desktop browser action cleanup timed out').catch(() => undefined);
    }
  }
}
function requireSurface(surfaces, id) {
  const surface = surfaces.get(id);
  if (!surface) throw new Error('surface not found');
  return surface;
}
function assertUrl(url) {
  if (!isAllowedUrl(url)) {
    throw new Error('surface URL is not allowed: use an HTTP(S) URL. Preview local HTML with a server bound to 127.0.0.1.');
  }
}
function isAllowedUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}
function normalizeBounds(value) {
  const { x, y, width, height } = value || {};
  if (![x, y, width, height].every(Number.isFinite) || width < 1 || height < 1) throw new Error('surface bounds are invalid');
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}
function sameViewport(a, b, includeScroll = true) {
  if (!a || !b) return a === b;
  return a.width === b.width && a.height === b.height && a.dpr === b.dpr
    && (!includeScroll || (a.scrollX === b.scrollX && a.scrollY === b.scrollY));
}

function assertObservedSurface(surface, input) {
  if (surface.inputEnabled) throw new Error('desktop browser is under human control');
  if (surface.pendingInput) throw new Error('previous Agent input is still unsettled');
  if (surface.pageStatus !== 'ready' || (input.generation ?? surface.observedDocument) !== surface.documentRevision) {
    throw new Error('desktop browser document or viewport changed; inspect before interacting');
  }
}

async function inspectSurface(surface, timeoutMs) {
  const contents = surface.view.webContents;
  if (surface.pageStatus !== 'ready') return unavailableCapture(surface);
  const version = surface.documentRevision;
  let snapshot;
  try {
    snapshot = await withTimeout(executeInPage(contents, SNAPSHOT_SCRIPT), timeoutMs, 'desktop browser snapshot timed out');
  } catch (error) {
    if (version === surface.documentRevision) throw error;
  }
  if (version !== surface.documentRevision) return unavailableCapture(surface, surface.pageStatus === 'ready' ? 'loading' : surface.pageStatus);
  surface.observedDocument = version;
  return {
    ...snapshot,
    generation: version,
    pageStatus: 'ready',
    title: contents.getTitle(),
    url: contents.getURL(),
  };
}

function unavailableCapture(surface, pageStatus = surface.pageStatus) {
  return { generation: surface.documentRevision, pageStatus,
    title: '', url: surface.view.webContents.getURL(), text: '', targets: [] };
}

async function capturePageFrame(contents, timeoutMs) {
  const deadline = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Date.now() + timeoutMs : undefined;
  let primaryError;
  let emptyFrame = false;
  try {
    const image = await withTimeout(contents.capturePage(), timeoutMs, 'desktop browser page capture timed out');
    const png = image?.toPNG?.();
    if (Buffer.isBuffer(png)) {
      if (png.length > 0) return png;
      emptyFrame = true;
    }
  } catch (error) {
    primaryError = error;
  }
  const remainingMs = deadline === undefined ? timeoutMs : deadline - Date.now();
  // When a staged WebContentsView is not attached to the main window, capturePage() may fail
  // with an unavailable display surface; CDP Page.captureScreenshot reads directly from the renderer.
  if (contents.debugger && typeof contents.debugger.sendCommand === 'function' && (!Number.isFinite(remainingMs) || remainingMs > 0)) {
    return captureFrameViaDebugger(contents.debugger, remainingMs);
  }
  if (primaryError) throw primaryError;
  if (emptyFrame) return Buffer.alloc(0);
  throw new Error('desktop browser capture failed');
}

async function captureFrameViaDebugger(debuggerPort, timeoutMs) {
  const result = await withDebugger(debuggerPort, send => send('Page.captureScreenshot', { format: 'png' }), timeoutMs);
  return typeof result?.data === 'string' && result.data.length > 0
    ? Buffer.from(result.data, 'base64') : Buffer.alloc(0);
}

const debuggerUsers = new WeakMap();
async function withDebugger(debuggerPort, run, timeoutMs) {
  if (!debuggerPort) throw new Error('desktop browser input or capture channel unavailable');
  let session = debuggerUsers.get(debuggerPort);
  if (!session) {
    const owned = !debuggerPort.isAttached();
    if (owned) debuggerPort.attach('1.3');
    session = { users: 0, owned };
    debuggerUsers.set(debuggerPort, session);
  }
  session.users += 1;
  let expired = false;
  try {
    return await withTimeout(run((method, args) => {
      if (expired) throw new Error('desktop browser renderer command expired');
      return debuggerPort.sendCommand(method, args);
    }), timeoutMs, 'desktop browser renderer command timed out');
  } finally {
    expired = true;
    session.users -= 1;
    if (!session.users) {
      debuggerUsers.delete(debuggerPort);
      if (session.owned && debuggerPort.isAttached()) debuggerPort.detach();
    }
  }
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
const VIEWPORT_SCRIPT = '({ width: innerWidth, height: innerHeight, scrollX, scrollY, dpr: devicePixelRatio })';
const SNAPSHOT_SCRIPT = `(() => {
  const stableDigest = value => { let hash = 0; for (let index = 0; index < value.length; index++) hash = ((hash << 5) - hash + value.charCodeAt(index)) | 0; return Math.abs(hash).toString(16).padStart(10, '0').slice(-10); };
  const targetIdFor = (index, element) => {
    const role = element.getAttribute('role') || element.tagName.toLowerCase();
    const name = (element.getAttribute('aria-label') || element.placeholder || element.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 120);
    const href = element instanceof HTMLAnchorElement ? element.href : '';
    return \`target-\${index}-\${stableDigest(role + '\\u0000' + name + '\\u0000' + href)}\`;
  };
  let text = '';
  if (document.body && (document.body.checkVisibility?.({ checkOpacity: true }) ?? true)) {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (node instanceof Element) {
          const { display, opacity, contentVisibility } = getComputedStyle(node);
          return display === 'none' || opacity === '0' || contentVisibility === 'hidden'
            ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
        }
        return node.parentElement && getComputedStyle(node.parentElement).visibility === 'visible'
          ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      },
    });
    for (let node = walker.nextNode(); node && text.length < 1600; node = walker.nextNode()) {
      const segment = (node.textContent ?? '').replace(/\\s+/g, ' ').trim();
      if (segment) text += (text ? ' ' : '') + segment;
    }
  }
  return {
    viewport: ${VIEWPORT_SCRIPT},
    text: text.slice(0, 1600),
    targets: [...document.querySelectorAll('a,button,input,textarea,select,[role="button"],[contenteditable="true"]')]
      .filter(element => element.offsetParent !== null)
      .map((element, index) => ({ element, index }))
      .filter(({ element }) => element.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) ?? true)
      .slice(0, 24)
      .map(({ element, index }) => ({
        index,
        role: element.getAttribute('role') || element.tagName.toLowerCase(),
        name: (element.getAttribute('aria-label') || element.placeholder || element.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 120),
        href: element instanceof HTMLAnchorElement ? element.href : undefined,
        bounds: (() => { const rect = element.getBoundingClientRect(); return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }; })(),
        visible: true,
        enabled: !element.disabled,
        id: targetIdFor(index, element),
      })),
  };
})()`;

function interactionScript(input) {
  const { action, targetId, x, y, text, key } = input || {};
  if (!['click', 'click_at', 'type', 'press'].includes(action)) throw new Error('desktop browser interaction is invalid');
  if (action === 'type' && typeof text !== 'string') throw new Error('desktop browser type requires text');
  if (action === 'press' && (typeof key !== 'string' || !key)) throw new Error('desktop browser press requires key');
  if (action === 'click_at' && (!Number.isFinite(x) || !Number.isFinite(y))) throw new Error('desktop browser click_at requires x and y');
  if (action !== 'press' && action !== 'click_at' && typeof targetId !== 'string') throw new Error('desktop browser action requires targetId');
  const payload = JSON.stringify({ action, targetId, x, y, text, key });
  return `(() => {
    const input = ${payload};
    window.__4tormActionSource = 'agent';
    const stableDigest = value => { let hash = 0; for (let index = 0; index < value.length; index++) hash = ((hash << 5) - hash + value.charCodeAt(index)) | 0; return Math.abs(hash).toString(16).padStart(10, '0').slice(-10); };
    const targetIdFor = (index, element) => {
      const role = element.getAttribute('role') || element.tagName.toLowerCase();
      const name = (element.getAttribute('aria-label') || element.placeholder || element.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 120);
      const href = element instanceof HTMLAnchorElement ? element.href : '';
      return \`target-\${index}-\${stableDigest(role + '\\u0000' + name + '\\u0000' + href)}\`;
    };
    const resolveTarget = (elements, value) => {
      const match = /^target-(\\d+)-([a-f0-9]{10})$/.exec(value || '');
      if (!match) throw new Error('browser targetId is invalid');
      const index = Number(match[1]);
      const element = elements[index];
      if (!element || targetIdFor(index, element) !== value) throw new Error('browser targetId is stale');
      return element;
    };
    const elements = [...document.querySelectorAll('a,button,input,textarea,select,[role="button"],[contenteditable="true"]')]
      .filter(element => element.offsetParent !== null);
    const element = input.action === 'click_at' ? document.elementFromPoint(input.x, input.y) : input.action === 'press' && !input.targetId ? document.activeElement : resolveTarget(elements, input.targetId);
    if (!element) throw new Error('browser target is no longer available');
    element.focus?.();
    if (input.action === 'click_at') {
      const point = { bubbles: true, cancelable: true, clientX: input.x, clientY: input.y, button: 0, view: window };
      for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
        const EventClass = type.startsWith('pointer') ? PointerEvent : MouseEvent;
        element.dispatchEvent(new EventClass(type, { ...point, pointerId: 1, pointerType: 'mouse', isPrimary: true,
          buttons: type.endsWith('down') ? 1 : 0, detail: 1 }));
      }
      return;
    }
    if (input.action === 'click') { element.click(); queueMicrotask(() => { window.__4tormActionSource = undefined; }); return; }
    if (input.action === 'type') {
      if (!('value' in element)) throw new Error('browser target does not accept text');
      element.value = input.text;
      element.dispatchEvent(new Event('input', { bubbles: true }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
      queueMicrotask(() => { window.__4tormActionSource = undefined; }); return;
    }
    element.dispatchEvent(new KeyboardEvent('keydown', { key: input.key, bubbles: true }));
    element.dispatchEvent(new KeyboardEvent('keyup', { key: input.key, bubbles: true }));
    queueMicrotask(() => { window.__4tormActionSource = undefined; });
  })()`;
}

const EVENT_MONITOR_SCRIPT = `(() => {
  if (window.__4tormEventMonitor) return;
  window.__4tormEventMonitor = true;
  window.__4tormEvents = [];
  const push = (type, detail) => window.__4tormEvents.push({ source: window.__4tormActionSource === 'agent' ? 'agent' : 'human', type, detail });
  for (const type of ['click', 'input', 'change']) document.addEventListener(type, event => push(type, event.target?.tagName?.toLowerCase() || ''), true);
  document.addEventListener('focusin', event => push('focus', event.target?.tagName?.toLowerCase() || ''), true);
})()`;

async function readPageEvents(contents, timeoutMs) {
  return withTimeout(executeInPage(contents, `(() => { const events = window.__4tormEvents || []; window.__4tormEvents = []; return events; })()`),
    timeoutMs, 'desktop browser event read timed out')
    .then(events => Array.isArray(events) ? events.filter(isBrowserEvent) : [])
    .catch(() => []);
}

function isBrowserEvent(value) {
  return value && typeof value === 'object'
    && ['agent', 'human', 'page'].includes(value.source)
    && ['navigation', 'click', 'input', 'change', 'focus', 'mutation'].includes(value.type);
}

module.exports = { createSurfaceRegistry };
