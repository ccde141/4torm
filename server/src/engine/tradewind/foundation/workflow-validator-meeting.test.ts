import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { validateWorkflow } from './workflow-validator.js';
import type { WorkflowGraph } from './types';

test('meeting chair configuration is checked before execution, including an empty registry', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tradewind-chair-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'agents'));
  const registry = path.join(root, 'agents', 'registry.json');
  await fs.writeFile(registry, JSON.stringify({ chair: { model: 'local:test' }, unbound: { model: '' } }));
  const graph: WorkflowGraph = {
    nodes: ['entry', 'meeting', 'output'].map(type => ({
      id: type, type, label: type, position: { x: 0, y: 0 }, config: {},
    })),
    edges: [['entry', 'meeting'], ['meeting', 'output']].map(([source, target]) => ({
      id: `${source}-${target}`, source, target, sourcePort: 0, targetPort: 0, kind: 'handoff',
    })),
  };
  const check = async (chairAgentId: unknown) => {
    graph.nodes[1].config = { chairAgentId, participantNodeIds: [] };
    return validateWorkflow(graph, root, new Set(['entry', 'meeting', 'output']), 'manual');
  };
  for (const empty of [undefined, '', '   ', 42]) {
    assert.ok((await check(empty)).some(error => error.code === 'meeting-missing-chair' && error.nodeId === 'meeting'));
  }
  assert.ok((await check('deleted')).some(error => error.code === 'meeting-chair-not-found'));
  assert.ok((await check('unbound')).some(error => error.code === 'meeting-chair-missing-model'));
  assert.deepEqual(await check('chair'), []);
  await fs.writeFile(registry, '{}');
  assert.ok((await check('chair')).some(error => error.code === 'meeting-chair-not-found'));
});
