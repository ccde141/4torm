/**
 * Electron 主进程入口（HTTPS/2-on-localhost 架构）
 *
 * - dev：窗口加载 Vite dev server（http://localhost:5173），/api 由 Vite 代理转发到 Fastify(:3001)。
 * - prod：窗口加载 Fastify 自托管的 dist。
 * - 本机模式由 Electron 托管 Fastify；FOURTORM_BACKEND_URL 指定远程后端时只加载远程页面。
 *   触发条件：打包后（app.isPackaged）或显式 ELECTRON_PROD=1（未打包的生产预览）。
 *
 * 前端业务代码 / fetch / 流式接口均无需改动。
 */

const { app, BrowserWindow, WebContentsView, ipcMain, shell, nativeImage, dialog } = require('electron');
const { createSurfaceRegistry } = require('./surface-registry.cjs');
const { createDesktopBrowserBridge, createDesktopBrowserBridgeServer } = require('./desktop-browser-bridge.cjs');
const { createDesktopBrowserEndpoint } = require('./desktop-browser-endpoint.cjs');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const fs = require('node:fs');
const { certificatePath, isPinnedLocalCertificate, isServerReady, waitForServer } = require('./transport.cjs');
const { createServerRecovery } = require('./server-recovery.cjs');
const { shutdownOwnedServer } = require('./server-shutdown.cjs');
const { createRendererLifecycle } = require('./renderer-lifecycle.cjs');
const { resolveBackendMode, prepareBackend } = require('./backend-runtime.cjs');

// 生产模式：打包后必走；未打包时由 ELECTRON_PROD=1 触发生产预览（自托管 dist/）
const isProd = app.isPackaged || process.env.ELECTRON_PROD === '1';
const isDev = !isProd;
const shouldOpenDevTools = isDev && process.env.ELECTRON_OPEN_DEVTOOLS === '1';
const PROD_PORT = parseInt(process.env.PORT || '3001', 10);
const backendMode = resolveBackendMode({ isProd });
const SERVER_URL = `https://localhost:${PROD_PORT}`;
const CERT_PATH = certificatePath(path.join(__dirname, '..'));
const SERVER_NAME = process.env.FOURTORM_TLS_SERVERNAME || 'localhost';

// 应用名 + 任务栏标识（覆盖 package.json 的 npm 包名，避免显示 agent-dashboard）
app.setName('4torm');
if (process.platform === 'win32') app.setAppUserModelId('com.4torm.app');
const ownsSingleInstance = app.requestSingleInstanceLock();
if (!ownsSingleInstance) app.quit();

// 应用图标（风暴 logo，由 public/favicon.svg 光栅化生成）。Win 用 .ico，其余用 .png
const ICON_PATH = path.join(
  __dirname, '..', 'build',
  process.platform === 'win32' ? 'icon.ico' : 'icon.png',
);
// 用 nativeImage 显式加载（比传字符串路径更稳：文件缺失/格式问题不会静默退回默认）。
// 注意：未打包 dev 下 Windows 任务栏图标由 electron.exe 决定，此举主要钉死窗口标题栏图标；
// 任务栏/开始菜单要稳定用本图标，须 electron-builder 打包把图标嵌进 exe。
const APP_ICON = fs.existsSync(ICON_PATH) ? nativeImage.createFromPath(ICON_PATH) : undefined;
if (!APP_ICON || APP_ICON.isEmpty()) console.warn('[electron] 应用图标加载失败或为空：', ICON_PATH);

/** @type {BrowserWindow | null} */
let mainWindow = null;
const executionSurfaceRegistry = createSurfaceRegistry({
  WebContentsView,
  getWindow: () => mainWindow,
  createStagingWindow: createSurfaceStagingWindow,
});

/** 为未挂载到主窗口的桌面浏览器视窗提供离屏宿主，使其后台也能渲染并截屏。 */
function createSurfaceStagingWindow({ width, height }) {
  const host = new BrowserWindow({
    show: false,
    width,
    height,
    skipTaskbar: true,
    focusable: false,
    x: -32000,
    y: -32000,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  host.setIgnoreMouseEvents(true);
  host.showInactive();
  return host;
}
/** @type {import('node:child_process').ChildProcess | null} 本进程托管的 Fastify 子进程 */
let serverProc = null;
let serverStarting = null;
let serverShutdownToken = null;
let desktopBridgeServer = null;
let quitting = false;
let quitReady = false;
const serverRecovery = createServerRecovery({
  recover: () => ensureServerReady(),
  onFailure: error => console.error('[electron] server 意外退出后恢复失败：', error),
});

app.on('certificate-error', (event, webContents, url, _error, certificate, callback) => {
  const trusted = !backendMode.remote && webContents === mainWindow?.webContents && isPinnedLocalCertificate({
    url, fingerprint: certificate.fingerprint, certPath: CERT_PATH, port: PROD_PORT,
  });
  if (!trusted) return callback(false);
  event.preventDefault();
  callback(true);
});

/** 拉起 Fastify，并把桌面浏览器桥接能力限定为此子进程可见。 */
async function startServer() {
  if (backendMode.remote) throw new Error('远程客户端不能启动本机后端');
  if (serverProc || quitting) return;
  serverStarting ??= startDesktopBrowserBridge().then(bridge => {
    if (bridge && !quitting) spawnServer(bridge);
  }).catch(async error => {
    await retireDesktopBrowserBridge();
    throw error;
  }).finally(() => { serverStarting = null; });
  return serverStarting;
}

function spawnServer(bridge) {
  const serverDir = path.join(__dirname, '..', 'server');
  const tsxLoader = pathToFileURL(require.resolve('tsx')).href;
  const nodeRuntime = process.env.npm_node_execpath || process.execPath;
  const shutdownToken = randomBytes(32).toString('hex');
  // Load TypeScript in the owned Node process so the IPC channel reaches the actual backend.
  const child = spawn(nodeRuntime, ['--import', tsxLoader, 'src/index.ts'], {
    cwd: serverDir,
    env: {
      ...process.env,
      SERVE_STATIC: isProd ? '1' : '',
      NODE_ENV: isProd ? 'production' : 'development',
      PORT: String(PROD_PORT),
      FOURTORM_DESKTOP_BRIDGE: bridge.endpoint,
      FOURTORM_DESKTOP_BROWSER_TOKEN: bridge.token,
      FOURTORM_DESKTOP_SHUTDOWN_TOKEN: shutdownToken,
      ELECTRON_RUN_AS_NODE: '1',
    },
    stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
    windowsHide: true,
    shell: false,
  });
  serverProc = child;
  serverShutdownToken = shutdownToken;
  child.on('error', error => {
    console.error('[electron] server 进程错误：', error.message);
    if (!child.pid && serverProc === child) {
      serverProc = null;
      serverShutdownToken = null;
      void retireDesktopBrowserBridge();
    }
  });
  child.once('exit', (code, signal) => {
    if (!quitting || code !== 0) console.error(`[electron] server 进程退出 code=${code} signal=${signal}`);
    if (serverProc !== child) return;
    serverProc = null;
    serverShutdownToken = null;
    // The old backend's pages and IPC grants must be gone before a replacement can start.
    void retireDesktopBrowserBridge().then(() => serverRecovery.handleExit());
  });
}

async function ensureServerReady() {
  if (backendMode.remote || quitting) return;
  if (await isServerReady(SERVER_URL, CERT_PATH, SERVER_NAME)) return;
  if (quitting) return;
  await startServer();
  await waitForServer(SERVER_URL, CERT_PATH, SERVER_NAME);
}

async function startDesktopBrowserBridge() {
  const token = randomBytes(32).toString('hex');
  const address = createDesktopBrowserEndpoint();
  const bridge = createDesktopBrowserBridge({ token, registry: executionSurfaceRegistry });
  const server = createDesktopBrowserBridgeServer({ bridge, ...address });
  await server.listen();
  if (quitting) {
    await server.close();
    return;
  }
  desktopBridgeServer = server;
  return { endpoint: address.endpoint, token };
}

function retireDesktopBrowserBridge() {
  const bridgeServer = desktopBridgeServer;
  desktopBridgeServer = null;
  const closed = bridgeServer?.close().catch(error => console.error('[electron] desktop browser bridge close failed:', error));
  executionSurfaceRegistry.dispose();
  return closed ?? Promise.resolve();
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    title: '4torm',
    icon: APP_ICON,
    backgroundColor: '#0f172a', // 与 --color-bg-primary 一致，避免白屏闪烁
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false, // 允许 preload 使用 webUtils.getPathForFile
      additionalArguments: backendMode.remote ? ['--4torm-remote-client'] : [],
    },
  });

  mainWindow.once('ready-to-show', () => {
    if (APP_ICON && !APP_ICON.isEmpty()) mainWindow?.setIcon(APP_ICON); // 再钉一次，稳住窗口图标
    mainWindow?.show();
  });

  // 外部链接交给系统浏览器，不在应用内打开
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  const rendererLifecycle = createRendererLifecycle({
    app, window: mainWindow, dialog, ipcMain, url: backendMode.url,
    monitorMemory: process.env.FOURTORM_RENDERER_MONITOR === '1',
    beforeRecover: () => executionSurfaceRegistry.detachAll(),
  });
  mainWindow.webContents.on('did-start-navigation', (event, _url, isInPlace, isMainFrame) => {
    if ((event.isMainFrame ?? isMainFrame) && !(event.isSameDocument ?? isInPlace)) executionSurfaceRegistry.detachAll();
  });
  void rendererLifecycle.load();
  if (shouldOpenDevTools) mainWindow.webContents.openDevTools({ mode: 'detach' });

  mainWindow.on('close', event => {
    if (process.platform === 'darwin') { executionSurfaceRegistry.detachAll(); return; }
    if (quitReady) return;
    event.preventDefault();
    if (!quitting) setImmediate(() => { if (!quitting) app.quit(); });
  });
  mainWindow.on('closed', () => {
    rendererLifecycle.stop();
    mainWindow = null;
  });
}

ipcMain.handle('execution-surface:show', (event, input) => {
  assertMainWindowSender(event);
  if (quitting) return false;
  const request = parseSurfaceRequest(input);
  return executionSurfaceRegistry.show(request.executionId, request.bounds, request.leaseId);
});

ipcMain.handle('execution-surface:hide', (event, input) => {
  assertMainWindowSender(event);
  const request = parseSurfaceReference(input);
  executionSurfaceRegistry.hide(request.executionId, request.leaseId);
});

function assertMainWindowSender(event) {
  if (backendMode.remote) throw new Error('远程客户端不提供本机执行窗口');
  if (event.sender !== mainWindow?.webContents) throw new Error('execution surface request came from an unknown renderer');
}

function parseSurfaceRequest(input) {
  if (!input || typeof input !== 'object') throw new Error('execution surface request is invalid');
  return { executionId: parseSurfaceId(input.executionId), bounds: input.bounds, leaseId: parseSurfaceLease(input.leaseId) };
}

function parseSurfaceReference(input) {
  if (!input || typeof input !== 'object') throw new Error('execution surface request is invalid');
  return { executionId: parseSurfaceId(input.executionId), leaseId: parseSurfaceLease(input.leaseId) };
}

function parseSurfaceId(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9-]{1,128}$/.test(value)) throw new Error('execution surface id is invalid');
  return value;
}

function parseSurfaceLease(value) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^[a-zA-Z0-9-]{1,128}$/.test(value)) throw new Error('execution surface lease is invalid');
  return value;
}

if (ownsSingleInstance) {
  app.on('second-instance', () => {
    if (quitting) return;
    void (async () => {
      const recovered = !backendMode.remote && !(await isServerReady(SERVER_URL, CERT_PATH, SERVER_NAME));
      try {
        await ensureServerReady();
        if (quitting) return;
        if (!mainWindow) createWindow();
        else if (recovered) mainWindow.webContents.reload();
      } catch (error) {
        console.error('[electron] 重新唤醒时恢复 server 失败：', error.message);
      }
      focusMainWindow();
    })();
  });
  app.whenReady().then(async () => {
    try {
      await prepareBackend(backendMode, {
        startLocal: startServer,
        waitLocal: () => waitForServer(SERVER_URL, CERT_PATH, SERVER_NAME),
      });
    } catch (e) {
      if (quitting) return;
      console.error('[electron]', e.message, '—— 仍尝试加载窗口');
    }
    if (quitting) return;
    createWindow();
    app.on('activate', () => {
      void ensureServerReady()
        .then(() => {
          if (quitting) return;
          if (BrowserWindow.getAllWindows().length === 0) createWindow();
          else focusMainWindow();
        })
        .catch(error => console.error('[electron] 激活时恢复 server 失败：', error.message));
    });
  });

  app.on('before-quit', event => {
    if (quitReady) return;
    if (quitting) { event.preventDefault(); return; }
    serverRecovery.stop();
    quitting = true;
    if (!serverProc && !desktopBridgeServer && !serverStarting) {
      executionSurfaceRegistry.dispose();
      quitReady = true;
      return;
    }
    event.preventDefault();
    executionSurfaceRegistry.detachAll();
    void finishApplicationQuit();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}

async function finishApplicationQuit() {
  try {
    if (serverStarting) await serverStarting;
    const result = await shutdownOwnedServer(serverProc, serverShutdownToken, {
      onError: error => console.error('[electron] 无法发送后端退出请求：', error.message),
    });
    if (result !== 'exited') console.error(`[electron] 后端超过正常退出时限：${result}`);
  } catch (error) {
    console.error('[electron] 等待后端退出失败：', error.message);
  } finally {
    await retireDesktopBrowserBridge();
    quitReady = true;
    app.quit();
  }
}

function focusMainWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
}
