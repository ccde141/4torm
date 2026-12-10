import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { ProbeStatus } from '../../shared/probes/public.js';
import type { CollaborationContext } from './contracts.js';
import { CollaborationReceiptStore } from './receipts.js';
import { CollaborationRouter } from './router.js';

test('same verified snapshot reuses a scoped receipt, while later facts retain independent receipts', async t => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), '4torm-cross-area-receipt-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  let status: ProbeStatus = 'running';
  const router = new CollaborationRouter([{
    manifest: { id: 'test_area', title: 'Test', version: 1, methods: [], operation: { inspect: true } },
    handlers: {},
    operations: { inspect: async identity => identity.runId === 'run-1'
      ? { ...identity, title: 'Verified', status } : null },
  }]);
  const store = new CollaborationReceiptStore(dataDir, router);
  const context: CollaborationContext = {
    actor: { type: 'system', id: 'delegation', actingAs: 'system' },
    audience: 'internal', permissions: new Set(['observe']), enabledFeatures: new Set(['test_area']),
    requestId: 'delegation-1',
  };
  const source = { delegationId: 'delegation-1', feature: 'test_area', operationId: 'item-1', runId: 'run-1' };
  const extension = { schemaVersion: 1, data: { a: 'A', b: 'B' } };
  const [first, retry] = await Promise.all([
    store.issue({ ...source, extension }, context),
    store.issue({ ...source, extension: { ...extension, data: { b: 'B', a: 'A' } } }, context),
  ]);
  assert.deepEqual(first, retry);
  assert.equal(first.fact.status, 'running');

  status = 'completed';
  const latest = await store.issue({ ...source, extension }, context);
  assert.notEqual(latest.id, first.id);
  assert.equal(latest.fact.status, 'completed');

  const reopened = new CollaborationReceiptStore(dataDir, router);
  assert.deepEqual(await reopened.read(source.delegationId, first.id), first);
  assert.deepEqual(new Set((await reopened.list(source.delegationId)).map(receipt => receipt.id)), new Set([first.id, latest.id]));
  await assert.rejects(reopened.read('delegation-2', first.id), /未找到/);
  await assert.rejects(store.issue({ ...source, runId: 'missing' }, context), /运行句柄不存在/);
  await assert.rejects(store.issue(source, { ...context, enabledFeatures: new Set() }), /未启用/);
  assert.equal((await reopened.list(source.delegationId)).length, 2);
});
