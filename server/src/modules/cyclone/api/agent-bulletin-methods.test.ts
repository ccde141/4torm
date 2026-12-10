import assert from 'node:assert/strict';
import test from 'node:test';
import type { CycloneAgentBulletinService } from '../application/agent-bulletin-service.js';
import { cycloneAgentBulletinHandlers, cycloneAgentBulletinManifests } from './agent-bulletin-methods.js';

test('Agent 公告工具支持执行修改与管理撤回，拒绝伪造落款', async () => {
  const methods = cycloneAgentBulletinManifests();
  assert.deepEqual(methods.map(method => method.agentTool?.name), [
    'read_collaboration_bulletin', 'post_collaboration_bulletin',
    'update_collaboration_bulletin', 'revert_collaboration_bulletin',
  ]);
  assert.equal(methods[2].permission, 'intervene');
  assert.equal(methods[3].permission, 'administer');
  let call: unknown;
  const service = { post: async (...args: unknown[]) => { call = args; return { entry: {} }; } };
  const handlers = cycloneAgentBulletinHandlers(service as unknown as CycloneAgentBulletinService);
  assert.throws(() => handlers.postCollaborationBulletin.parse({
    workshopId: 'cyc-a', text: '进展', author: '人类',
  }));
  assert.throws(() => handlers.postCollaborationBulletin.parse({
    workshopId: 'cyc-a', text: '进展', op: 'remove',
  }));
  assert.throws(() => handlers.updateCollaborationBulletin.parse({
    workshopId: 'cyc-a', operations: [{ op: 'restore', id: 'b-a', text: '进展', author: '人类' }],
  }));
  const input = handlers.postCollaborationBulletin.parse({ workshopId: 'cyc-a', text: '进展' });
  await handlers.postCollaborationBulletin.invoke({ actor: { type: 'agent', id: 'agent-a' } } as never,
    input);
  assert.deepEqual(call, ['cyc-a', '进展', 'agent-a', 'agent']);
});

test('历史读取及本地主管的移除操作要求管理授权', async () => {
  const source = { history: (...args: unknown[]) => args, update: (...args: unknown[]) => args };
  const handlers = cycloneAgentBulletinHandlers(source as unknown as CycloneAgentBulletinService);
  const context = { actor: { type: 'agent', id: 'agent-a', actingAs: 'human' }, audience: 'internal',
    requestId: 'supervisor:cyc-a:request', enabledFeatures: new Set(['cyclone']),
    permissions: new Set(['observe', 'intervene']) } as const;
  const read = handlers.readCollaborationBulletin.parse({ workshopId: 'cyc-a', view: 'history' });
  const update = handlers.updateCollaborationBulletin.parse({ workshopId: 'cyc-a', operations: [{ op: 'remove', id: 'b-a' }] });
  assert.throws(() => handlers.readCollaborationBulletin.invoke(context as never, read), /需要管理授权/);
  assert.throws(() => handlers.updateCollaborationBulletin.invoke(context as never, update), /需要管理授权/);
  const external = { ...context, audience: 'agent', requestId: 'delegation-x' };
  assert.deepEqual(handlers.updateCollaborationBulletin.invoke(external as never, update),
    ['cyc-a', [{ op: 'remove', id: 'b-a' }], 'agent-a', 'agent']);
  assert.deepEqual(handlers.readCollaborationBulletin.invoke({ ...external, delegationAdminister: true } as never, read),
    ['cyc-a', undefined, undefined]);
});
