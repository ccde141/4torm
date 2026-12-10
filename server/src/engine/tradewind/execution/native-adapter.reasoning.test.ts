import assert from 'node:assert/strict';
import test from 'node:test';
import { translateNativeLoopEvent } from './native-adapter.js';

test('Tradewind native adapter 保留 reasoning 事件', () => {
  assert.deepEqual(
    translateNativeLoopEvent({ type: 'reasoning', chunk: '原生思考' }),
    { type: 'reasoning', content: '原生思考' },
  );
});

test('Tradewind native adapter 不在终态消费前重复推送错误', () => {
  assert.equal(translateNativeLoopEvent({ type: 'error', message: 'failed' }), undefined);
});

test('Tradewind native adapter 保留工具参数进度及真实阶段心跳', () => {
  const progress = { type: 'tool-progress', stage: 'preparing', tool: 'read_file', argumentChars: 48, elapsed: 600 } as const;
  const heartbeat = { type: 'heartbeat', phase: 'tool-exec', elapsed: 5_000 } as const;
  assert.deepEqual(translateNativeLoopEvent(progress), progress);
  assert.deepEqual(translateNativeLoopEvent(heartbeat), heartbeat);
});
