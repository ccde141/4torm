import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { CollaborationRouter } from '../engine/collaboration/router.js';
import { CycloneCoordinatorTrace } from '../modules/cyclone/public.js';
import { resolveToolTransportContract } from '../model-runtime/config/tool-transport-contract.js';
import { agentRegistryFile, providersFile } from './data-paths.js';
import { createFeatureDelegationRuntime } from './feature-delegation.js';

for (const native of [true, false]) test(`coordinator ${native ? 'native' : 'text'} loop retains its actual reasoning and tool results`, { timeout: 10_000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cyclone-observation-'));
  const trace = new CycloneCoordinatorTrace(dir);
  const router = new CollaborationRouter([{
    manifest: { id: 'cyclone', title: 'Fixture', version: 1,
      agentCapability: { id: 'cyclone', title: 'Fixture', route: 'Read fixture', guidance: 'Read and report' }, methods: [{
      id: 'readFixture', kind: 'query', audiences: ['agent'], permission: 'observe', output: { mode: 'inline' },
      inputSchema: { type: 'object' }, agentTool: { name: 'read_fixture', description: 'Read fixture' },
    }] },
    handlers: { readFixture: { parse: input => input, invoke: async () => ({ verified: 42 }) } },
  }]);
  const runtime = createFeatureDelegationRuntime(dir, router, [{ feature: 'cyclone', instructions: 'Read and report.', actions: ['read_fixture'] }],
    [], [], new Map([['cyclone', trace]]));
  let calls = 0;
  let failure: unknown;
  const server = createServer(async (request, response) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const input = JSON.parse(Buffer.concat(chunks).toString());
      assert.equal(!!input.tools?.length, native);
      calls++;
      const name = calls === 1 ? 'read_fixture' : 'report_delegation';
      const args = calls === 1 ? {} : { kind: 'delivery', text: 'Verified 42.' };
      const delta = native ? { tool_calls: [{ index: 0, id: `call_${calls}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }
        : { content: JSON.stringify({ type: 'tool_call', name, arguments: args }) };
      response.setHeader('Content-Type', 'text/event-stream');
      response.end([ { reasoning_content: 'Checking the real fixture.' }, delta ].map(value =>
        `data: ${JSON.stringify({ choices: [{ delta: value, finish_reason: null }] })}\n\n`).join('')
        + `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: native ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
    } catch (error) { failure = error; response.statusCode = 400; response.end('Fixture failed'); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await runtime.dispose(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(dir, { recursive: true, force: true }); });
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const provider = { id: 'fixture', baseUrl: `http://127.0.0.1:${address.port}/v1`, models: ['model'] };
  const evidence = native ? {} : { toolTransports: { model: { status: 'text-required', checkedAt: new Date().toISOString(), fingerprint: resolveToolTransportContract(provider, 'model').fingerprint } } };
  for (const [file, data] of [[agentRegistryFile(dir), { season: { model: 'fixture:model' } }], [providersFile(dir), { providers: [{ ...provider, ...evidence }] }]] as const) {
    await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, JSON.stringify(data));
  }
  await runtime.engine.initialize(); await runtime.settings.bind('cyclone', 'fixture:model');
  const owner = { agentId: 'season', sessionId: 'source-session' };
  const record = await runtime.engine.create(owner, { feature: 'cyclone', access: 'inspect', objective: 'Check the fixture.' });
  for (let i = 0; i < 150; i++) {
    assert.ifError(failure);
    const current = await runtime.engine.inspect(owner, record.id);
    if (current.status === 'failed') assert.fail(current.reports.at(-1)?.text);
    if (current.status === 'delivery' && (await trace.read(record.id))?.entries.at(-1)?.type === 'finish') break;
    await delay(20);
  }
  assert.equal((await runtime.engine.inspect(owner, record.id)).status, 'delivery');
  await runtime.dispose();
  const saved = await new CycloneCoordinatorTrace(dir).read(record.id);
  assert.ok(saved?.entries.some(entry => entry.type === 'reasoning' && entry.text === 'Checking the real fixture.'), JSON.stringify(saved?.entries));
  assert.ok(saved?.entries.some(entry => entry.type === 'tool-call' && entry.tool === 'read_fixture'));
  assert.ok(saved?.entries.some(entry => entry.type === 'tool-result' && entry.tool === 'read_fixture' && entry.text.includes('42')));
  assert.equal(saved?.entries.at(-1)?.type, 'finish');
  assert.equal(calls, 2);
});
