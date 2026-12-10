import assert from 'node:assert/strict';
import test from 'node:test';
import type { CycloneAgentDispatchService } from '../application/agent-dispatch-service.js';
import { cycloneAgentDispatchHandlers, cycloneAgentDispatchManifests } from './agent-dispatch-methods.js';

test('Agent 派发工具覆盖分页、带入、已读和忽略，每项决策独立授权', async () => {
  const methods = cycloneAgentDispatchManifests();
  const names = methods.map(method => method.agentTool?.name);
  assert.deepEqual(names, ['list_collaboration_dispatches',
    'read_collaboration_dispatch', 'include_collaboration_dispatch', 'dismiss_collaboration_dispatch',
    'mark_collaboration_dispatch_read', 'mark_collaboration_seat_dispatches_read']);
  assert.ok(methods.slice(3).every(method => method.permission === 'intervene'));
  let action: unknown;
  const service = { include: async (...args: unknown[]) => { action = args; return { id: 'd-a' }; } };
  const handlers = cycloneAgentDispatchHandlers(service as unknown as CycloneAgentDispatchService);
  assert.throws(() => handlers.includeCollaborationDispatch.parse({
    workshopId: 'cyc-a', roomId: 'room-a', dispatchId: 'd-a', action: 'dismiss',
  }));
  assert.throws(() => handlers.readCollaborationDispatch.parse({
    workshopId: 'cyc-a', dispatchId: 'd-a', part: 'all',
  }));
  const input = handlers.includeCollaborationDispatch.parse({
    workshopId: 'cyc-a', roomId: 'room-a', dispatchId: 'd-a',
  });
  await handlers.includeCollaborationDispatch.invoke({} as never, input);
  assert.deepEqual(action, ['cyc-a', 'room-a', 'd-a']);
});
