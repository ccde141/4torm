import assert from 'node:assert/strict';
import test from 'node:test';
import { performGracefulShutdown } from './graceful-shutdown.js';

test('优雅退出按停止生产者到关闭服务的顺序执行', async () => {
  const order: string[] = [];

  await performGracefulShutdown({
    stopScheduler: () => { order.push('scheduler'); },
    stopMonsoon: async () => { order.push('monsoon'); },
    stopTradewind: async () => { order.push('tradewind'); },
    drainTide: async () => { order.push('tide'); },
    drainCyclone: async () => { order.push('cyclone'); },
    drainConvection: async () => { order.push('convection'); },
    stopBackgroundExecutions: async () => { order.push('background'); },
    stopBrowserExecutions: async () => { order.push('browser'); },
    drainWrites: async () => { order.push('writes'); },
    shutdownMcp: () => { order.push('mcp'); },
    closeServer: async () => { order.push('server'); },
  }, 100);

  assert.deepEqual(order, [
    'scheduler', 'monsoon', 'tradewind', 'tide', 'cyclone', 'convection',
    'background', 'browser', 'writes', 'mcp', 'server',
  ]);
});

test('潮汐排空超时后，其他工区已经收到停止信号，最终写盘有独立时间', async () => {
  const signalled: string[] = [];
  const order: string[] = [];
  const writing = Promise.withResolvers<void>();
  const wrote = Promise.withResolvers<void>();
  const shutdown = performGracefulShutdown({
    stopScheduler: () => {},
    stopMonsoon: async () => { signalled.push('monsoon'); },
    stopTradewind: async () => { signalled.push('tradewind'); },
    drainTide: () => { signalled.push('tide'); return new Promise<void>(() => {}); },
    drainCyclone: async () => { signalled.push('cyclone'); },
    drainConvection: async () => { signalled.push('convection'); },
    stopBackgroundExecutions: async () => { signalled.push('background'); },
    stopBrowserExecutions: async () => { signalled.push('browser'); },
    drainWrites: async () => { writing.resolve(); await wrote.promise; order.push('writes'); },
    shutdownMcp: () => { order.push('mcp'); },
    closeServer: async () => { order.push('server'); },
  }, 5, 500);
  const failed = assert.rejects(shutdown, /潮汐.*5ms/);
  assert.deepEqual(signalled, ['monsoon', 'tradewind', 'tide', 'cyclone', 'convection', 'background', 'browser']);
  await writing.promise;
  assert.deepEqual(order, []);
  wrote.resolve();
  await failed;
  assert.deepEqual(order, ['writes', 'mcp', 'server']);
});

test('写盘超时及 MCP 失败仍会触发关闭 HTTP，并保留所有失败原因', async () => {
  let serverClosed = false;
  await assert.rejects(performGracefulShutdown({
    stopScheduler: () => {},
    stopMonsoon: async () => { throw new Error('test module drain error'); },
    stopTradewind: async () => {},
    drainTide: async () => {},
    drainCyclone: async () => {},
    drainConvection: async () => {},
    stopBackgroundExecutions: async () => {},
    stopBrowserExecutions: async () => {},
    drainWrites: () => new Promise<void>(() => {}),
    shutdownMcp: () => { throw new Error('test MCP close error'); },
    closeServer: async () => { serverClosed = true; },
  }, 500, 5), (error: AggregateError) => {
    assert.deepEqual(error.errors.map((failure: Error) => failure.message), [
      '季风排空失败: test module drain error', '原子写入排空超过 5ms', 'MCP 关闭失败: test MCP close error',
    ]);
    return true;
  });
  assert.equal(serverClosed, true);
});
