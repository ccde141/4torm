/**
 * 4torm Server — Fastify 独立后端入口
 *
 * 端口：3001（前端 Vite dev server 通过 proxy 转发 /api/* 到这里）
 */

import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import path from 'node:path';
import fs from 'node:fs';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { storageRoutes } from './routes/storage.js';
import { skinRoutes } from './routes/skin.js';
import { skinVideoRoutes } from './routes/skin-video.js';
import { toolRoutes } from './routes/tools.js';
import { skillsRoutes } from './routes/skills.js';
import { stopActiveTradewindExecution, tradewindRoutes } from './routes/tradewind.js';
import { convectionRoutes } from './routes/convection.js';
import { agentWorkspaceRoutes } from './routes/agent-workspace.js';
import { tideRoutes } from './routes/tide.js';
import { createTideFeature } from './modules/tide/public.js';
import { internalContext } from './engine/collaboration/internal-context.js';
import { createMonsoonFeature, createMonsoonCompactionPort, createMonsoonWorkRecallSource, monsoonRoutes } from './modules/monsoon/public.js';
import { bindWorkRecallSource } from './engine/shared/memory-recall/index.js';
import { createTradewindFeature, createTradewindDelegationTarget, TRADEWIND_DELEGATION_RECEIVER,
  TradewindCoordinatorTrace, tradewindCoordinatorRoutes } from './modules/tradewind/public.js';
import { createConvectionFeature } from './modules/convection/public.js';
import { createCycloneFeature, CYCLONE_DELEGATION_TARGET, CycloneCoordinatorTrace } from './modules/cyclone/public.js';
import { applyDeveloperMode } from './config/developer-mode.js';
import { readPublicBrowserOrigin } from './config/browser-origin.js';
import { installTransportShutdown } from './config/transport-shutdown.js';
import { installRequestLogging } from './config/request-logger.js';
import { drainAtomicWrites } from './engine/shared/atomic-io.js';
import { resumeCycloneDispatches, shutdownCycloneDispatches } from './engine/cyclone/dispatch-queue.js';
import { recoverCycloneContacts, shutdownCycloneContacts } from './engine/cyclone/contact-communication.js';
import { initMcpManager, shutdownMcpManager } from './engine/shared/mcp-manager.js';
import { performGracefulShutdown } from './services/graceful-shutdown.js';
import { claimDataDirectory } from './services/data-directory-lease.js';
import { recoverStartupState, StartupRecoveryDiagnostics } from './services/startup-recovery.js';
import { getAllAgentActivities } from './engine/shared/agent-activity.js';
import { agentAvatarRoutes } from './routes/agent-avatar.js';
import { executionObserver } from './services/execution-observer.js';
import { backgroundExecutions } from './services/background-execution.js';
import { browserRuntime } from './services/browser-runtime.js';
import { modelRuntimeRoutes } from './routes/model-runtime.js';
import { taskboardRoutes } from './routes/taskboard.js';
import { installFrameworkErrorHandler } from './routes/error-handler.js';
import { collaborationRoutes } from './routes/collaboration.js';
import { createCollaborationRuntime } from './engine/collaboration/runtime.js';
import { FeedbackEngine } from './engine/feedback/public.js';
import { feedbackRoutes } from './routes/feedback.js';
import { configureAgentCollaborationGateway, readAgentCollaborationCatalog } from './engine/collaboration/agent-gateway.js';
import { configureDynamicToolNames } from './tools/tool-name-policy.js';
import { installHumanIdentityPort } from './routes/collaboration-context.js';
import { loadTransportCredentials } from './config/transport.js';
import { agentRoutes } from './modules/agents/public.js';
import { createRuntimeSettingsPort } from './modules/runtime-settings/public.js';
import { runtimeSettingsRoutes } from './routes/runtime-settings.js';
import { enforceBrowserOrigin, browserCorsOrigin } from './utils/sse.js';
import { createConnectionAccess, readConnectionConfiguration } from './config/connection-access.js';
import { connectionRoutes } from './routes/connection.js';
import { drainProviderWrites } from './model-runtime/config/provider-store.js';
import { toolMediaRoutes } from './routes/tool-media.js';
import { delegationSettingsRoutes } from './routes/delegation-settings.js';
import { cycloneCoordinatorRoutes } from './routes/cyclone-coordinator.js';
import { createDelegationObservation } from './engine/delegation/observation.js';
import { isSessionDelegationOwner } from './engine/delegation/public.js';
import { createFeatureDelegationRuntime, type CoordinatorObservationPort } from './services/feature-delegation.js';

applyDeveloperMode();
// Validate before allocating transport/runtime resources; this setting grants no identity.
readPublicBrowserOrigin();
const connectionConfig = readConnectionConfiguration();
type ShutdownSource = 'SIGINT' | 'SIGTERM' | 'desktop' | 'desktop-disconnected';
let startupComplete = false;
let pendingShutdown: ShutdownSource | undefined;
let shutdownPromise: Promise<void> | null = null;

process.on('SIGINT', () => requestShutdown('SIGINT'));
process.on('SIGTERM', () => requestShutdown('SIGTERM'));
const desktopShutdownToken = process.env.FOURTORM_DESKTOP_SHUTDOWN_TOKEN;
delete process.env.FOURTORM_DESKTOP_SHUTDOWN_TOKEN;
if (process.connected && desktopShutdownToken && /^[a-f0-9]{64}$/.test(desktopShutdownToken)) {
  const expected = Buffer.from(desktopShutdownToken, 'hex');
  process.on('message', (message: { type?: unknown; token?: unknown } | null) => {
    if (message?.type === '4torm:shutdown' && typeof message.token === 'string' && /^[a-f0-9]{64}$/.test(message.token)
      && timingSafeEqual(Buffer.from(message.token, 'hex'), expected)) requestShutdown('desktop');
  });
  process.on('disconnect', () => requestShutdown('desktop-disconnected'));
}

// A process-private capability authorizes only server-to-server tool execution.
process.env.FOURTORM_INTERNAL_TOKEN = randomBytes(32).toString('hex');
if (!process.env.TOOL_BRIDGE_URL) {
  const bridgeHost = ['::', '::1'].includes(connectionConfig.host) ? '[::1]'
    : connectionConfig.host === 'localhost' ? 'localhost' : '127.0.0.1';
  process.env.TOOL_BRIDGE_URL = `https://${bridgeHost}:${process.env.PORT || '3001'}`;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
export const DATA_DIR = process.env.FOURTORM_DATA_DIR
  ? path.resolve(process.env.FOURTORM_DATA_DIR)
  : path.join(PROJECT_ROOT, 'data');
await claimDataDirectory(DATA_DIR);
const transport = await loadTransportCredentials(DATA_DIR);
process.env.FOURTORM_INTERNAL_CERT_FILE = transport.certPath;
process.env.FOURTORM_INTERNAL_SERVERNAME = transport.serverName;

// 功能区仅依赖 Fastify 公共路由 API；原始 SSE 响应由共享 transport 边界处理协议差异。
const app = Fastify({
  http2: true,
  https: { key: transport.key, cert: transport.cert, allowHTTP1: true },
  logger: { level: 'warn' }, // 只打印 warn/error，请求日志由自定义 hook 控制
  bodyLimit: 30 * 1024 * 1024, // 30MB（自定义底纹图片 20MB 经 base64 膨胀约 27MB）
}) as unknown as FastifyInstance;

installTransportShutdown(app);
app.addHook('onRequest', enforceBrowserOrigin);
await app.register(cors, { origin: browserCorsOrigin, credentials: true,
  exposedHeaders: ['x-4torm-auth-required'] });
const connectionAccess = createConnectionAccess({
  configuration: connectionConfig,
  internalToken: process.env.FOURTORM_INTERNAL_TOKEN,
  desktopBrowser: Boolean(process.env.FOURTORM_DESKTOP_BRIDGE) && !connectionConfig.accessToken,
  enabledFeatures: () => collaborationRouter.registeredFeatures(),
});
app.addHook('onRequest', connectionAccess.guard);

app.addHook('onRequest', async (_request, reply) => {
  if (shutdownPromise) return reply.status(503).send({
    error: '服务器正在关闭', errorCode: 'SERVER_SHUTTING_DOWN', errorKind: 'cancelled',
  });
  if (!startupComplete) return reply.status(503).send({
    error: '服务器正在恢复运行记录', errorCode: 'SERVER_STARTING', errorKind: 'unavailable',
  });
});

// 全局错误兜底：旧 error 字段兼容，并附加稳定错误身份；未知异常不泄露堆栈。
installFrameworkErrorHandler(app);
installHumanIdentityPort(app, connectionAccess.identity);
await app.register(connectionRoutes, { prefix: '/api/connection', access: connectionAccess });

// 让路由能访问 dataDir
app.decorate('dataDir', DATA_DIR);
app.decorate('projectRoot', PROJECT_ROOT);

// Fastify 默认解析 JSON body，但 storage write 需要 raw text
app.addContentTypeParser(
  'text/plain', { parseAs: 'string' },
  (_req, body, done) => { done(null, body); },
);
app.addContentTypeParser(
  'application/octet-stream', { parseAs: 'string' },
  (_req, body, done) => { done(null, body); },
);

// 初始化数据目录
fs.mkdirSync(DATA_DIR, { recursive: true });
const feedback = new FeedbackEngine();
const monsoonFeature = createMonsoonFeature({ dataDir: DATA_DIR,
  branchDelegations: owner => featureDelegation.branchHistory(owner), delegation: {
  snapshot: owner => featureDelegation.monsoon.snapshot(owner),
  subscribe: (owner, listener) => featureDelegation.monsoon.subscribe(owner, listener),
  acknowledge: (owner, id, revision) => featureDelegation.monsoon.acknowledge(owner, id, revision),
}, collaborationActivity: {
  open: (scope, context) => feedback.activity.open(scope, context),
} });
const monsoonCompaction = createMonsoonCompactionPort(DATA_DIR);
bindWorkRecallSource(DATA_DIR, createMonsoonWorkRecallSource(DATA_DIR));
const tideFeature = createTideFeature({ dataDir: DATA_DIR, seasonSessions: monsoonFeature.externalSessions,
  seasonCompaction: async (agentId, sessionId, onNotice, signal) => {
    const prepared = await monsoonCompaction.prepare({ agentId, sessionId });
    try { await prepared.run({ signal: signal ?? new AbortController().signal, onChunk: () => {}, onNotice }); }
    finally { prepared.dispose?.(); }
  } });
const tradewindFeature = createTradewindFeature({ dataDir: DATA_DIR });
const convectionFeature = createConvectionFeature({ dataDir: DATA_DIR });
const cycloneFeature = createCycloneFeature({ dataDir: DATA_DIR });
const collaborationRouter = createCollaborationRuntime({
  settingsPort: createRuntimeSettingsPort(DATA_DIR),
  modules: [monsoonFeature.module, convectionFeature.module, cycloneFeature.module, tradewindFeature.module, tideFeature.module],
  presencePort: { read: getAllAgentActivities },
  activity: feedback.activity,
});
feedback.bindOperations(collaborationRouter);
cycloneFeature.connectSupervisorRouter(collaborationRouter);
installRequestLogging(app, [
  monsoonFeature.module.manifest, convectionFeature.module.manifest,
  cycloneFeature.module.manifest, tradewindFeature.module.manifest, tideFeature.module.manifest,
]);
tideFeature.scheduler.bindScheduledTrigger(taskId => collaborationRouter.invoke({
  feature: 'tide', method: 'triggerScheduledTask', input: { taskId },
}, internalContext('tide.scheduler', randomUUID(), 'tide')));
const cycloneCoordinatorTrace = new CycloneCoordinatorTrace(DATA_DIR);
const tradewindCoordinatorTrace = new TradewindCoordinatorTrace(DATA_DIR);
const featureDelegation = createFeatureDelegationRuntime(DATA_DIR, collaborationRouter,
  [CYCLONE_DELEGATION_TARGET, createTradewindDelegationTarget(DATA_DIR)], [TRADEWIND_DELEGATION_RECEIVER], [],
  new Map<string, CoordinatorObservationPort>([['cyclone', cycloneCoordinatorTrace], ['tradewind', tradewindCoordinatorTrace]]),
  { resolve: async owner => isSessionDelegationOwner(owner) ? monsoonFeature.delegationSource.model(owner) : undefined });
feedback.activity.registerSource('delegation', featureDelegation.activity);
configureAgentCollaborationGateway(featureDelegation.gateway);
configureDynamicToolNames(() => [...readAgentCollaborationCatalog().map(tool => tool.name),
  ...cycloneFeature.supervisorToolNames()]);

const startupRecovery = new StartupRecoveryDiagnostics(issue => app.log.warn(issue, '启动恢复遇到异常记录或依赖'));

async function recoverServerState(): Promise<void> {
  const recovery = await recoverStartupState(DATA_DIR, {
    recoverDeletions: () => tideFeature.tasks.recoverDeletions(),
    recoverRuns: () => tideFeature.scheduler.recoverRuns(),
  }, startupRecovery);
  const [crashedMonsoonRuns, crashedConvectionRuns, crashedCycloneRuns, crashedObservations] = await Promise.all([
    startupRecovery.run('monsoon-runs', async () => {
      const crashed = await monsoonFeature.runtime.initialize();
      startupRecovery.recordIssues('monsoon-runs', monsoonFeature.runtime.recoveryIssues());
      return crashed;
    }),
    startupRecovery.run('convection-runs', async () => {
      const crashed = await convectionFeature.runs.initialize();
      startupRecovery.recordIssues('convection-runs', convectionFeature.runs.recoveryIssues());
      return crashed;
    }),
    startupRecovery.run('cyclone-runs', async () => {
      const crashed = await cycloneFeature.runs.initialize();
      startupRecovery.recordIssues('cyclone-runs', cycloneFeature.runs.recoveryIssues());
      return crashed;
    }),
    startupRecovery.run('execution-observations', () => executionObserver.restore(
      path.join(DATA_DIR, 'runtime', 'execution-observations.json'))),
    startupRecovery.run('cyclone-contacts', () => recoverCycloneContacts(DATA_DIR)),
    startupRecovery.run('delegation', () => featureDelegation.engine.initialize()),
  ]);
  if (recovery.releasedAgents.length > 0) {
    console.log(`[startup] 释放死锁 Agent: ${recovery.releasedAgents.join(', ')}`);
  }
  if (recovery.crashedRuns > 0) console.log(`[startup] 标记异常中断的信风运行: ${recovery.crashedRuns}`);
  if (recovery.removedTempFiles > 0) console.log(`[startup] 清理原子写残留临时文件: ${recovery.removedTempFiles}`);
  if (recovery.failedCycloneDispatches > 0) {
    console.log(`[startup] 标记异常中断的气旋派发: ${recovery.failedCycloneDispatches}`);
  }
  if (crashedObservations) console.log(`[startup] 标记异常中断的终端观察: ${crashedObservations}`);
  if (crashedMonsoonRuns) console.log(`[startup] 标记异常中断的季风执行: ${crashedMonsoonRuns}`);
  if (crashedConvectionRuns) console.log(`[startup] 标记异常中断的对流轮次: ${crashedConvectionRuns}`);
  if (crashedCycloneRuns) console.log(`[startup] 标记异常中断的气旋执行: ${crashedCycloneRuns}`);
  if (recovery.crashedTideRuns > 0) console.log(`[startup] 标记异常中断的潮汐执行: ${recovery.crashedTideRuns}`);
}

// 注册路由
await app.register(storageRoutes, { prefix: '/api/storage' });
await app.register(toolMediaRoutes, { prefix: '/api/tool-media', router: collaborationRouter });
await app.register(runtimeSettingsRoutes, { prefix: '/api/settings', router: collaborationRouter });
await app.register(delegationSettingsRoutes, { prefix: '/api/settings', settings: featureDelegation.settings });
await app.register(cycloneCoordinatorRoutes, { prefix: '/api/cyclone',
  observation: createDelegationObservation(DATA_DIR), router: collaborationRouter, trace: cycloneCoordinatorTrace });
await app.register(tradewindCoordinatorRoutes, { prefix: '/api/tradewind',
  observation: createDelegationObservation(DATA_DIR), trace: tradewindCoordinatorTrace,
  sourceTitle: monsoonFeature.delegationSource.title, recentRuns: tradewindFeature.recentRuns });
await app.register(taskboardRoutes, { prefix: '/api/taskboard' });
await app.register(modelRuntimeRoutes, { prefix: '/api/model-runtime' });
await app.register(skinRoutes, { prefix: '/skin' });
await app.register(skinVideoRoutes, { prefix: '/api/skin-video' });
await app.register(toolRoutes, { prefix: '/api/tools' });
await app.register(skillsRoutes, { prefix: '/api/skills' });
await app.register(tradewindRoutes, {
  prefix: '/api/tradewind', router: collaborationRouter,
});
await app.register(convectionRoutes, {
  prefix: '/api/convection', router: collaborationRouter, feature: convectionFeature,
});
await app.register(agentWorkspaceRoutes, { prefix: '/api/chat' });
await app.register(monsoonRoutes, {
  prefix: '/api/conversation', feature: monsoonFeature, router: collaborationRouter,
});
await app.register(agentAvatarRoutes, { prefix: '/api/agents' });
await app.register(agentRoutes, { prefix: '/api/agents' });
await app.register(tideRoutes, {
  prefix: '/api/tide', feature: tideFeature, router: collaborationRouter,
});
await app.register(collaborationRoutes, {
  prefix: '/api/collaboration',
  router: collaborationRouter,
});
await app.register(feedbackRoutes, { prefix: '/api/feedback', feedback });
import { mcpRoutes } from './routes/mcp';
await app.register(mcpRoutes, { prefix: '/api/mcp' });
import { cycloneRoutes } from './routes/cyclone';
await app.register(cycloneRoutes, {
  prefix: '/api/cyclone', feature: cycloneFeature, router: collaborationRouter,
});
import { cycloneDispatchRoutes } from './routes/cyclone-dispatch';
await app.register(cycloneDispatchRoutes, {
  prefix: '/api/cyclone', feature: cycloneFeature, router: collaborationRouter,
});
import { cycloneOrganizationRoutes } from './routes/cyclone-organization';
await app.register(cycloneOrganizationRoutes, {
  prefix: '/api/cyclone', feature: cycloneFeature, router: collaborationRouter,
});
import { cycloneActivityRoutes } from './routes/cyclone-activity';
await app.register(cycloneActivityRoutes, {
  prefix: '/api/cyclone', feature: cycloneFeature, router: collaborationRouter,
});
import { memoryRoutes } from './routes/memory';
await app.register(memoryRoutes, { prefix: '/api/memory' });

// 健康检查
app.get('/api/health', async () => ({ ...startupRecovery.health(), ts: Date.now() }));

// 文档站（VitePress 构建产物）自托管在 /docs/。
// dev：Fastify 在 :3001，前端经 Vite 代理 /docs → 此处；prod：与应用同进程托管。
// 应用内「文档」按钮统一指向 /docs/，dev/prod 无需区分。需先跑过 npm run docs:build。
const DOCS_DIST = path.join(PROJECT_ROOT, 'docs', '.vitepress', 'dist');
if (fs.existsSync(DOCS_DIST)) {
  await app.register(fastifyStatic, {
    root: DOCS_DIST,
    prefix: '/docs/',
    decorateReply: false, // 避免与下方应用静态托管的 reply.sendFile 装饰冲突
  });
  console.log(`[startup] 文档托管已启用：/docs/ → ${DOCS_DIST}`);
} else {
  console.log('[startup] 未发现文档构建产物（docs/.vitepress/dist），/docs 未挂载。先跑 npm run docs:build');
}

// 生产：托管前端构建产物 dist/（dev 由 Vite dev server 提供，本块不启用）。
// 由 SERVE_STATIC=1 或 NODE_ENV=production 触发；Electron 打包后用此自托管，
// 业务 /api、/skin 路由已先注册，优先级高于静态文件。
const DIST_DIR = path.join(PROJECT_ROOT, 'dist');
const SERVE_STATIC = process.env.SERVE_STATIC === '1' || process.env.NODE_ENV === 'production';
if (SERVE_STATIC && fs.existsSync(DIST_DIR)) {
  await app.register(fastifyStatic, { root: DIST_DIR, prefix: '/', wildcard: false });
  // SPA 回退：非 /api、非 /skin 的 GET 未命中静态文件 → 返回 index.html（前端路由自处理）
  app.setNotFoundHandler((req, reply) => {
    if (req.method === 'GET' && !req.url.startsWith('/api') && !req.url.startsWith('/skin') && !req.url.startsWith('/docs')) {
      return reply.sendFile('index.html');
    }
    return reply.status(404).send({ error: 'Not Found' });
  });
  console.log(`[startup] 静态托管已启用：${DIST_DIR}`);
}

const PORT = parseInt(process.env.PORT || '3001', 10);

function requestShutdown(signal: ShutdownSource): void {
  if (shutdownPromise) return;
  if (!startupComplete) {
    pendingShutdown ??= signal;
    return;
  }
  console.log(`[shutdown] 收到 ${signal}，开始排空运行时写入`);
  shutdownPromise = performGracefulShutdown({
    stopScheduler: () => tideFeature.scheduler.beginShutdown(),
    stopMonsoon: async () => {
      const results = await Promise.allSettled([monsoonFeature.runtime.shutdown(), featureDelegation.dispose()]);
      const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
      if (errors.length) throw new AggregateError(errors, '季风或委托执行收尾失败');
    },
    stopTradewind: stopActiveTradewindExecution,
    drainTide: () => tideFeature.scheduler.drain(),
    drainCyclone: async () => {
      const results = await Promise.allSettled([
        cycloneFeature.shutdown(), shutdownCycloneContacts(DATA_DIR), shutdownCycloneDispatches(DATA_DIR),
      ]);
      const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
      if (errors.length) throw new AggregateError(errors, '气旋子任务收尾失败');
    },
    drainConvection: () => convectionFeature.discussionRounds.shutdown(),
    stopBackgroundExecutions: () => backgroundExecutions.shutdown(),
    stopBrowserExecutions: () => browserRuntime.shutdown(),
    drainWrites: async () => {
      const results = await Promise.allSettled([
        executionObserver.flush(), drainProviderWrites(), drainAtomicWrites(),
      ]);
      await drainAtomicWrites();
      const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
      if (errors.length) throw new AggregateError(errors, '运行记录或配置写入收尾失败');
    },
    shutdownMcp: shutdownMcpManager,
    closeServer: () => app.close(),
  }).then(() => {
    console.log('[shutdown] 排空完成');
    process.exit(0);
  }).catch((error) => {
    console.error('[shutdown] 排空失败:', (error as Error).message);
    process.exit(1);
  });
}

try {
  // Local mode remains loopback-only; a public listener requires configured identity.
  await app.listen({ port: PORT, host: connectionConfig.host });
  if (!pendingShutdown) await recoverServerState();
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
startupComplete = true;
if (pendingShutdown) {
  requestShutdown(pendingShutdown);
} else {
  // Routes and recovery must both be ready before background producers begin.
  if (!startupRecovery.failed('tide-runs') && !startupRecovery.failed('agent-locks')) tideFeature.scheduler.start();
  void initMcpManager(DATA_DIR)
    .catch(error => console.error('[MCP] init failed:', error.message))
    .finally(async () => {
      if (!shutdownPromise && !startupRecovery.failed('cyclone-dispatches') && !startupRecovery.failed('cyclone-runs')
        && !startupRecovery.failed('agent-locks')) {
        await startupRecovery.run('cyclone-dispatch-resume', () => resumeCycloneDispatches(DATA_DIR));
      }
    });
  const address = app.server.address();
  console.log(`4torm HTTPS/2 server listening on :${typeof address === 'object' && address ? address.port : PORT}`);
  if (!startupRecovery.failed('delegation') && !startupRecovery.failed('agent-locks')) {
    await startupRecovery.run('delegation-monitoring', () => featureDelegation.restoreOperations());
  }
}

export { app };
