import assert from 'node:assert/strict';
import test from 'node:test';
import { buildVirtualToolDefs } from './virtual-tools.js';
import { createSessionToolCaller } from './session-tool-dispatcher.js';
import { FileChangeLedger } from './file-change-ledger.js';

test('普通会话工具目录不再提供旧 delegate，是否交互均不能重新开启', () => {
  for (const interactive of [true, false]) {
    assert.ok(!buildVirtualToolDefs(interactive).some(tool => tool.name === 'delegate'));
  }
  assert.ok(buildVirtualToolDefs(true).some(tool => tool.name === 'ask'));
});

test('旧历史再次调用 delegate 时明确拒绝，不落到拦截器或通用工具执行器', async () => {
  let intercepted = false;
  const events: Array<{ type: string; ok?: boolean }> = [];
  const caller = createSessionToolCaller({ dataDir: 'unused', agentId: 'fixture', model: 'local:test',
    workspace: '.', sandboxLevel: 'project', signal: new AbortController().signal,
    guideToolDefs: [], ledger: new FileChangeLedger(), setPendingRegistration: () => {},
    interceptTool: () => { intercepted = true; return 'should not execute'; },
    emit: event => events.push(event) });
  const outcome = await caller.call('delegate', { task: 'old task' });
  assert.equal(intercepted, false);
  assert.equal(typeof outcome, 'object');
  assert.equal((outcome as { ok: boolean }).ok, false);
  assert.match((outcome as { result: string }).result, /已移除/);
  assert.deepEqual(events.map(event => event.type), ['tool-call', 'tool-result']);
});
