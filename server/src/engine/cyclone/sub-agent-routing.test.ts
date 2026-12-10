import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { makeToolCaller, type SeatEvent } from './seat-runner.js';
import { execContactOutcome } from './contact.js';
import { shutdownCycloneContacts } from './contact-communication.js';
import { createWorkshop } from './workshop-store.js';
import { addSeat } from './seat-store.js';
import { workshopWorkspace } from './paths.js';
import { resolveToolTransportContract } from '../../model-runtime/config/tool-transport-contract.js';

for (const native of [true, false]) {
  for (const entry of ['seat', 'contact'] as const) {
    test(`气旋 ${entry}/${native ? 'native' : 'text'} 子任务使用公共目录并在本区补交结果`, async t => {
      const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cyclone-subagent-route-'));
      t.after(async () => {
        await shutdownCycloneContacts(dataDir);
        await fs.rm(dataDir, { recursive: true, force: true });
      });
      const workshop = await createWorkshop(dataDir);
      const source = await addSeat(dataDir, workshop.id, { agentId: 'worker', title: '发起工位' });
      const target = await addSeat(dataDir, workshop.id, { agentId: 'worker', title: '协助工位' });
      const workspace = workshopWorkspace(dataDir, workshop.id);
      const personal = path.join(dataDir, 'personal');
      const executors = path.join(dataDir, 'tools', 'executors');
      for (const dir of [workspace, personal, executors, path.join(dataDir, 'agents')]) {
        await fs.mkdir(dir, { recursive: true });
      }
      await fs.writeFile(path.join(workspace, 'evidence.txt'), 'PUBLIC-EVIDENCE');
      await fs.writeFile(path.join(personal, 'evidence.txt'), 'PRIVATE-EVIDENCE');
      for (const name of ['read_file.js', '_resolve.js']) {
        await fs.copyFile(new URL(`../../../../data/tools/executors/${name}`, import.meta.url), path.join(executors, name));
      }
      const provider = { id: 'fixture', baseUrl: 'https://cyclone-subagent.invalid/v1', models: ['model'] };
      await fs.writeFile(path.join(dataDir, 'providers.json'), JSON.stringify({ providers: [{ ...provider,
        toolTransports: { model: { status: native ? 'native-confirmed' : 'text-required', checkedAt: 'fixture',
          fingerprint: resolveToolTransportContract(provider, 'model').fingerprint } } }] }));
      await fs.writeFile(path.join(dataDir, 'agents', 'registry.json'), JSON.stringify({ worker: {
        model: 'fixture:model', config: { workspace: personal, toolMode: 'selected', tools: ['read_file'] },
      } }));
      const children: Array<{ messages: Array<{ role: string; content: string }> }> = [];
      let parentCalls = 0;
      t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
        const body = JSON.parse(String(init.body));
        const child = body.messages.some((m: { content: unknown }) => typeof m.content === 'string' && m.content.startsWith('任务：'));
        if (child) children.push(body);
        else parentCalls++;
        assert.ok(children.length <= 3 && parentCalls <= 2, '没有重复启动或无界补交');
        const name = child ? (children.length === 1 ? 'read_file' : 'done') : 'delegate';
        const args = child ? (children.length === 1 ? { filePath: 'evidence.txt' } : { summary: '公共证据核对完成' })
          : { task: '核对 evidence.txt', context: '', systemPrompt: '核对证据' };
        const plain = child && children.length === 2 ? '核对完毕'
          : !child && parentCalls === 2 ? '工位已收到子任务结果' : undefined;
        const delta = plain ? { content: plain } : native
          ? { tool_calls: [{ index: 0, id: `call-${children.length}-${parentCalls}`, type: 'function',
            function: { name, arguments: JSON.stringify(args) } }] }
          : { content: JSON.stringify({ type: 'tool_call', name, arguments: args }) };
        return new Response(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: native && !plain ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`,
          { headers: { 'content-type': 'text/event-stream' } });
      });
      const events: SeatEvent[] = [];
      const outcome = entry === 'seat'
        ? await makeToolCaller({ dataDir, workshopId: workshop.id, seatId: source.id, seatTitle: source.title,
          agentId: 'worker', sandboxLevel: 'project', wsDir: workspace, signal: new AbortController().signal,
          onEvent: e => events.push(e), onToolRegistration: () => {}, onExecution: () => {},
        }).call('delegate', { task: '核对 evidence.txt' })
        : await execContactOutcome({ dataDir, workshopId: workshop.id, fromSeatId: source.id, fromTitle: source.title, depth: 0 },
          target.title, '请拆一个子任务核对证据', { admissionMs: 2_000, replyMs: 2_000 });
      assert.equal(typeof outcome === 'string' ? false : outcome.ok, true, JSON.stringify(outcome));
      assert.equal(children.length, 3);
      assert.match(JSON.stringify(children[2].messages), /PUBLIC-EVIDENCE/);
      assert.doesNotMatch(JSON.stringify(children[2].messages), /PRIVATE-EVIDENCE/);
      assert.match(children[2].messages.at(-1)?.content ?? '', /done/);
      if (entry === 'seat') {
        assert.equal(events.filter(e => e.type === 'delegate-tool-call').length, 1);
        assert.equal(events.filter(e => e.type === 'delegate-done').length, 1);
      }
    });
  }
}
