import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { once } from 'node:events';
import { EventEmitter } from 'node:events';
import { formatTextToolCall } from '../shared/text-tool-protocol.js';
import { SessionRunner } from './session-runner.js';

for (const native of [true, false]) test(`a parked Monsoon turn refreshes managed tools on wake (${native})`,
  { timeout: 4000 }, async t => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), '4torm-live-delegation-tools-'));
    t.after(() => rm(dataDir, { recursive: true, force: true }));
    await writeFile(path.join(dataDir, 'providers.json'), JSON.stringify({ providers: [{
      id: 'fixture', baseUrl: 'http://127.0.0.1:9/v1', models: ['model'],
    }] }));
    const states = new EventEmitter();
    let pending = true;
    let directAllowed = false;
    let requests = 0;
    const initial = definition('start_delegation');
    const direct = definition('framework_capability_custom');
    const definitions = [initial];
    const invoked: string[] = [];
    function definition(name: string) { return { name, description: name, parameters: { type: 'object' } }; }

    t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as {
        tools?: { function: { name: string } }[]; messages: { role: string; content: string }[];
      };
      requests++;
      const expected = requests === 1 ? initial.name : direct.name;
      const withheld = requests === 1 ? direct.name : initial.name;
      if (native) {
        assert.ok(body.tools?.some(tool => tool.function.name === expected));
        assert.ok(!body.tools.some(tool => tool.function.name === withheld));
      } else {
        const system = body.messages.find(message => message.role === 'system')?.content;
        assert.ok(system?.includes(expected));
        assert.ok(!system.includes(withheld));
      }
      if (requests === 2) return sse(native ? { tool_calls: [{ index: 0, id: 'recovered', type: 'function',
        function: { name: direct.name, arguments: '{}' } }] } : { content: formatTextToolCall(direct.name, {}) }, native);
      return sse({ content: 'Done.' });
    });
    const runner = new SessionRunner({ dataDir, agentId: 'season', sessionId: 'live', native,
      model: 'fixture:model', temperature: 0, toolMode: 'selected', toolNames: [], skillIds: [],
      workspace: '.', sandboxLevel: 'project',
      extension: { definitions, async call(name) { invoked.push(name); return 'ok'; }, async refresh() {
        if (!directAllowed || definitions[0] === direct) return false;
        definitions.splice(0, 1, direct);
        return true;
      } },
      reportHandoff: () => ({
        state: async () => ({ outstanding: pending, ready: !pending && requests === 1 }),
        beforeModel: async () => undefined,
        subscribe(listener) { states.on('change', listener); return () => { states.off('change', listener); }; },
        close() {},
      }),
    });
    const parked = once(states, 'parked');
    const turn = runner.chat('Coordinator routing', [
      { role: 'system', content: 'Coordinator routing' }, { role: 'user', content: 'Start work.' },
    ], event => { if (event.type === 'heartbeat' && event.phase === 'delegation-waiting') states.emit('parked'); }, 'run');
    await parked;
    pending = false;
    directAllowed = true;
    states.emit('change');
    await turn;
    assert.equal(requests, 3);
    assert.deepEqual(invoked, [direct.name]);
  });

function sse(delta: object, tool = false) {
  return new Response(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: tool ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`,
    { headers: { 'Content-Type': 'text/event-stream' } });
}
