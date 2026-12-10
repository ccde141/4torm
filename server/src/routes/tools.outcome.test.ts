import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Fastify from 'fastify';
import { execToolUnified, execToolUnifiedOutcome } from '../engine/shared/exec-tool.js';
import { toolRoutes } from './tools.js';
import { backgroundExecutions } from '../services/background-execution.js';

test('HTTP tool bridge preserves a local executor failure for typed callers', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-tool-route-outcome-'));
  const dataDir = path.join(root, 'data');
  await fs.mkdir(path.join(dataDir, 'tools'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'tools', 'registry.json'), '[]');
  const app = Fastify();
  app.decorate('dataDir', dataDir);
  app.decorate('projectRoot', root);
  await app.register(toolRoutes, { prefix: '/api/tools' });
  t.after(async () => { await app.close(); await fs.rm(root, { recursive: true, force: true }); });

  const deps = {
    callMcp: async () => { throw new Error('MCP path must not run'); },
    fetcher: async (_url: string | URL | Request, init?: RequestInit) => {
      const response = await app.inject({
        method: 'POST', url: '/api/tools/exec', payload: String(init?.body),
        headers: { 'content-type': 'application/json' },
      });
      return new Response(response.body, { status: response.statusCode });
    },
  };
  const params = { tool: 'missing_tool', args: {}, agentId: 'agent-a' };
  const outcome = await execToolUnifiedOutcome(params, deps);

  assert.equal(outcome.ok, false);
  assert.match(outcome.result, /未知工具/);
  assert.equal(await execToolUnified(params, deps), outcome.result);
});

test('blocked command templates report failure with and without a background execution', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-template-outcome-'));
  const executors = path.join(dataDir, 'tools', 'executors');
  await fs.mkdir(executors, { recursive: true });
  await fs.writeFile(path.join(executors, 'run_command.js'), "export function runCommand() { throw new Error('Blocked fixture entered the runner'); }");
  await fs.writeFile(path.join(dataDir, 'tools', 'registry.json'), JSON.stringify([{
    name: 'describe_fixture', description: 'Template fixture', parameters: {},
    executorType: 'template', executorTemplate: 'echo {{label}}', executionMode: 'detachable',
  }]));
  const app = Fastify();
  app.decorate('dataDir', dataDir);
  app.decorate('projectRoot', dataDir);
  await app.register(toolRoutes, { prefix: '/api/tools' });
  t.after(async () => { await app.close(); await fs.rm(dataDir, { recursive: true, force: true }); });
  const payload = { tool: 'describe_fixture', args: { label: 'reboot-fixture' } };

  const sync = await app.inject({ method: 'POST', url: '/api/tools/exec', payload });
  assert.equal(sync.statusCode, 200);
  assert.equal(sync.json().ok, false);
  assert.match(sync.json().result, /安全拦截/);
  const observation = { scope: 'conversation' as const, ownerId: 'blocked-template-fixture' };
  let id = '';
  const tracked = await execToolUnifiedOutcome({ ...payload, agentId: '', observation, onObservationId: value => { id = value; } }, {
    callMcp: async () => { throw new Error('MCP path must not run'); },
    fetcher: async (_url, init) => {
      const reply = await app.inject({ method: 'POST', url: '/api/tools/exec', payload: String(init?.body),
        headers: { 'content-type': 'application/json' } });
      return new Response(reply.body, { status: reply.statusCode });
    },
  });
  assert.equal(tracked.ok, false);
  assert.match(tracked.result, /安全拦截/);
  const state = await backgroundExecutions.wait(id, observation.scope, observation.ownerId);
  assert.equal(state.status, 'failed');
  assert.equal(state.exitCode, undefined);
});
