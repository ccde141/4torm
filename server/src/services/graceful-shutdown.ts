export interface GracefulShutdownHooks {
  /** Stop new ticks and synchronously signal any active scheduled work. */
  stopScheduler(): void;
  stopMonsoon(): Promise<void>;
  stopTradewind(): Promise<void>;
  drainTide(): Promise<void>;
  drainCyclone(): Promise<void>;
  drainConvection(): Promise<void>;
  stopBackgroundExecutions(): Promise<void>;
  stopBrowserExecutions(): Promise<void>;
  drainWrites(): Promise<void>;
  shutdownMcp(): void | Promise<void>;
  closeServer(): Promise<void>;
}

export async function performGracefulShutdown(
  hooks: GracefulShutdownHooks,
  drainTimeoutMs = 10_000,
  finalStepTimeoutMs = 3_000,
): Promise<void> {
  // Each stop hook broadcasts immediately and returns its own drain promise.
  // Start all hooks before waiting for any one runtime to finish.
  const runtimes = await Promise.allSettled([
    runStep('调度器停止', hooks.stopScheduler, drainTimeoutMs),
    runStep('季风排空', hooks.stopMonsoon, drainTimeoutMs),
    runStep('信风排空', hooks.stopTradewind, drainTimeoutMs),
    runStep('潮汐排空', hooks.drainTide, drainTimeoutMs),
    runStep('气旋排空', hooks.drainCyclone, drainTimeoutMs),
    runStep('对流排空', hooks.drainConvection, drainTimeoutMs),
    runStep('后台执行排空', hooks.stopBackgroundExecutions, drainTimeoutMs),
    runStep('浏览器关闭', hooks.stopBrowserExecutions, drainTimeoutMs),
  ]);
  const failures = runtimes.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
  const finalSteps = [
    ['原子写入排空', hooks.drainWrites],
    ['MCP 关闭', hooks.shutdownMcp],
    ['HTTP 服务关闭', hooks.closeServer],
  ] as const;
  for (const [name, action] of finalSteps) {
    try { await runStep(name, action, finalStepTimeoutMs); }
    catch (error) { failures.push(error); }
  }
  if (failures.length) throw new AggregateError(failures,
    failures.map(failure => failure.message).join('，'));
}

async function runStep(name: string, action: () => void | Promise<void>, timeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${name}超过 ${timeoutMs}ms`)), timeoutMs);
  });
  const pending = (async () => {
    try { await action(); }
    catch (error) {
      throw new Error(`${name}失败: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  })();
  try {
    await Promise.race([pending, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
