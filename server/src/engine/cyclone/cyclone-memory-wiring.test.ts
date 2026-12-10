import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { LoadedAgent } from '../shared/agent-loader.js';
import { withCycloneMemoryTools } from './cyclone-memory.js';
import { buildSeatContactSystemPrompt, buildSeatRoomSystemPrompt, buildSeatSystemPrompt } from './seat-prompt.js';

const cycloneDir = fileURLToPath(new URL('.', import.meta.url));

function readCycloneSource(fileName: string): string {
  return fs.readFileSync(`${cycloneDir}${fileName}`, 'utf8');
}

test('气旋私聊、群聊与工位联络都接入按需记忆工具', () => {
  const seat = readCycloneSource('seat-runner.ts');
  const room = readCycloneSource('room-runner.ts');
  const contact = readCycloneSource('contact.ts');

  for (const source of [seat, room, contact]) {
    assert.match(source, /withCycloneMemoryTools/);
    assert.match(source, /executeCycloneMemoryTool/);
    assert.doesNotMatch(source, /buildCycloneMemoryPrompt|recallMemory/);
  }
});

test('气旋提示词引导按需查记忆，文本和原生模式都保留工具入口', t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), '4torm-cyclone-memory-prompt-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const agent: LoadedAgent = { id: 'agent-a', name: 'Agent A', model: 'test:model', rolePrompt: '', temperature: 0.7,
    promptProfile: 'balanced', tools: [], toolMode: 'selected', skills: [], workspace: '', sandboxLevel: 'relaxed' };
  const opts = { dataDir, workshopId: 'workshop-a', agent, native: false, wsRelPath: 'workspace',
    seat: { id: 'seat-a', title: '核验', agentId: agent.id, rolePrompt: '', messages: [], createdAt: '', updatedAt: '' },
    toolDefs: withCycloneMemoryTools([], { workshopId: 'workshop-a', seatId: 'seat-a' }) };
  for (const native of [false, true]) {
    const request = { ...opts, native };
    for (const prompt of [buildSeatSystemPrompt(request), buildSeatRoomSystemPrompt({ ...request, topic: '核验' }),
      buildSeatContactSystemPrompt({ ...request, fromTitle: '工程' })]) {
      assert.match(prompt, /## 按需查询记忆/);
      assert.match(prompt, /seat_memory_read/);
      assert.match(prompt, /recall_search/);
      assert.doesNotMatch(prompt, /回想起的记忆|已在上方召回/);
      if (!native) assert.ok(prompt.indexOf('## 按需查询记忆') < prompt.indexOf('## 文本工具调用协议'));
    }
  }
});
