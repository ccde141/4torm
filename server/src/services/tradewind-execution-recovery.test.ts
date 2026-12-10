import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { CollaborationContext } from '../engine/collaboration/contracts.js';
import { CollaborationRouter } from '../engine/collaboration/router.js';
import { FrameworkError } from '../engine/shared/framework-error.js';
import type { WorkflowGraph, WorkflowMode } from '../engine/tradewind/foundation/types/index.js';
import { handoffGraphHash, loadHandoffRecovery, writeHandoffCheckpoint, type QueuedHandoffCheckpoint } from
  '../engine/tradewind/orchestrator/handoff-checkpoint.js';
import { createTradewindFeature } from '../modules/tradewind/public.js';
import { getActiveTradewindOrchestrator, readTradewindRunRecovery, resumeTradewindExecution,
  startTradewindExecution, stopActiveTradewindExecution } from './tradewind-execution.js';
import { agentRegistryFile } from './data-paths.js';

const timestamp = '2026-01-01T00:00:00.000Z';

async function fixture(t: test.TestContext, mode: WorkflowMode = 'manual') {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-tradewind-takeover-'));
  const identity = { dataDir, workflowId: 'workflow', executionId: 'archived-run' };
  t.after(async () => {
    await stopActiveTradewindExecution({ ...identity, executionId: undefined });
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const runDir = path.join(dataDir, 'tradewind', 'runs', identity.workflowId, identity.executionId);
  const graph: WorkflowGraph = { orchestration: 'handoff', nodes: ['entry', 'agent', 'output'].map(type => ({
    id: type, type, label: type, position: { x: 0, y: 0 },
    config: type === 'agent' ? { agentId: 'already-finished-agent' } : {},
  })), edges: [
    { id: 'first', source: 'entry', target: 'agent', sourcePort: 0, targetPort: 0, kind: 'handoff' },
    { id: 'second', source: 'agent', target: 'output', sourcePort: 0, targetPort: 0, kind: 'handoff' },
  ] };
  const trigger = { source: 'conversation', agentId: 'requester', sessionId: 'original-session' };
  const checkpoint: QueuedHandoffCheckpoint = { schemaVersion: 1, workflowId: identity.workflowId,
    executionId: identity.executionId, mode, revision: 4, graphHash: handoffGraphHash(graph), updatedAt: timestamp,
    entryNodeId: 'entry', rootEnvelopeId: 'root', phase: 'queued', nodeId: 'output', edgeId: 'second',
    sourceStartedAt: timestamp, envelope: { source: 'agent', activationId: 'output-attempt',
      sourceActivationId: 'finished-attempt', handoffId: 'sealed-handoff', envelopeId: 'root',
      executionId: identity.executionId, portIndex: 0, content: 'sealed output', contentType: 'text/plain',
      eventTypeId: 'work-done', timestamp, sentAt: timestamp, receivedAt: timestamp } };
  await fs.mkdir(runDir, { recursive: true });
  const registry = agentRegistryFile(dataDir);
  await fs.mkdir(path.dirname(registry), { recursive: true });
  await fs.writeFile(registry, JSON.stringify({ 'another-agent': {} }));
  await fs.writeFile(path.join(runDir, 'graph-snapshot.json'), JSON.stringify(graph));
  await fs.writeFile(path.join(runDir, 'meta.json'), JSON.stringify({
    workflowId: identity.workflowId, executionId: identity.executionId, startTime: timestamp,
    endTime: timestamp, status: 'crashed', trigger,
  }));
  await writeHandoffCheckpoint(runDir, checkpoint, new AbortController().signal);
  return { identity, graph, trigger, checkpoint, runDir };
}

function hasCode(code: string) {
  return (error: unknown) => error instanceof FrameworkError && error.data.code === code;
}

test('takeover preserves the pinned run, previous activation and exact queued envelope', async t => {
  const { identity, graph, trigger, checkpoint, runDir } = await fixture(t);
  const previous = JSON.stringify({ timestamp, nodeId: 'agent', eventTypeId: 'agent-round-finished' }) + '\n';
  const partial = Buffer.concat([Buffer.from('{"nodeId":"'), Buffer.from([0xe4, 0xb8])]);
  const trace = path.join(runDir, 'events.jsonl');
  await fs.writeFile(trace, Buffer.concat([Buffer.from(previous), partial]));
  assert.deepEqual(await readTradewindRunRecovery(identity), {
    state: 'queued', canResume: true, nodeId: 'output', revision: checkpoint.revision,
  });
  await assert.rejects(resumeTradewindExecution({ ...identity, expectedCheckpointRevision: 3 }),
    hasCode('TRADEWIND_RECOVERY_REVISION_CHANGED'));
  assert.deepEqual(await fs.readFile(trace), Buffer.concat([Buffer.from(previous), partial]));

  const first = resumeTradewindExecution({ ...identity, expectedCheckpointRevision: checkpoint.revision });
  await assert.rejects(resumeTradewindExecution({ ...identity, expectedCheckpointRevision: checkpoint.revision }),
    hasCode('TRADEWIND_EXECUTION_BUSY'));
  const result = await first;
  assert.equal(result.executionId, identity.executionId);
  assert.equal(result.runDir, runDir);
  assert.equal(await getActiveTradewindOrchestrator(identity)!.whenSettled(), 'done');
  assert.equal(await fs.readFile(path.join(runDir, 'graph-snapshot.json'), 'utf8'), JSON.stringify(graph));
  const meta = JSON.parse(await fs.readFile(path.join(runDir, 'meta.json'), 'utf8'));
  assert.equal(meta.status, 'done');
  assert.equal(meta.startTime, timestamp);
  assert.deepEqual(meta.trigger, trigger);
  const output = JSON.parse(await fs.readFile(path.join(runDir, 'output.json'), 'utf8'));
  assert.equal(output[0].content, checkpoint.envelope.content);
  assert.equal(output[0].activationId, checkpoint.envelope.activationId);

  const saved = (await fs.readdir(runDir)).filter(name => name.startsWith('events.partial-'));
  assert.equal(saved.length, 1);
  const backup = JSON.parse(await fs.readFile(path.join(runDir, saved[0]), 'utf8'));
  assert.equal(backup.byteOffset, Buffer.byteLength(previous));
  assert.deepEqual(Buffer.from(backup.bytes, 'base64'), partial);
  const events = (await fs.readFile(trace, 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(events.filter(event => event.eventTypeId === 'node-activate').map(event => event.nodeId), ['output']);
  assert.equal(events[0].eventTypeId, 'agent-round-finished');
  const started = events.find(event => event.eventTypeId === 'activation-started');
  assert.equal(started.payload.resumedFromRevision, checkpoint.revision);
  assert.equal(started.payload.handoffId, checkpoint.envelope.handoffId);
});

test('a nonregular trace refuses takeover and leaves the workflow slot available', async t => {
  const { identity, checkpoint, runDir } = await fixture(t);
  await fs.mkdir(path.join(runDir, 'events.jsonl'));
  await assert.rejects(resumeTradewindExecution({ ...identity, expectedCheckpointRevision: checkpoint.revision }),
    hasCode('TRADEWIND_RECOVERY_TRACE_INVALID'));
  assert.equal(JSON.parse(await fs.readFile(path.join(runDir, 'meta.json'), 'utf8')).status, 'crashed');
  await assert.rejects(startTradewindExecution({ ...identity, graph: { nodes: [], edges: [] },
    trigger: { source: 'user' } }), /校验未通过/);
});

test('authorized Agent recovery returns an acceptance for the original durable run', async t => {
  const { identity, checkpoint } = await fixture(t);
  const { dataDir, ...input } = identity;
  const router = new CollaborationRouter([createTradewindFeature({ dataDir }).module]);
  const agent: CollaborationContext = {
    actor: { type: 'agent', id: 'coordinator:tradewind', actingAs: 'human' }, audience: 'agent',
    enabledFeatures: new Set(['tradewind']), permissions: new Set(['observe']), requestId: 'test',
  };
  const lookup = { feature: 'tradewind', method: 'readWorkflowRunRecovery', input };
  const resume = { ...lookup, method: 'continueWorkflowRun',
    input: { ...input, expectedCheckpointRevision: checkpoint.revision } };
  assert.deepEqual(await router.invoke(lookup, agent),
    { revision: checkpoint.revision, state: 'queued', nodeId: 'output', canResume: true });
  await assert.rejects(router.invoke(resume, agent), hasCode('CAPABILITY_PERMISSION_DENIED'));
  const admin: CollaborationContext = { ...agent, permissions: new Set(['observe', 'administer']) };
  await assert.rejects(router.invoke({ ...resume, input: { ...resume.input, expectedCheckpointRevision: 1 } }, admin),
    hasCode('TRADEWIND_RECOVERY_REVISION_CHANGED'));
  const operation = { operationId: input.workflowId, runId: input.executionId };
  assert.deepEqual(await router.invoke(resume, admin), {
    ...input, ...operation, workflowName: input.workflowId, status: 'accepted',
  });
  assert.equal(await getActiveTradewindOrchestrator(identity)!.whenSettled(), 'done');
  assert.equal((await router.inspectOperation('tradewind', operation, agent)).status, 'completed');
});

test('an Agent binding is still required when its archived node is queued', async t => {
  const { identity, checkpoint, runDir } = await fixture(t);
  await writeHandoffCheckpoint(runDir, { ...checkpoint, nodeId: 'agent', edgeId: 'first',
    envelope: { ...checkpoint.envelope, source: 'entry' } }, new AbortController().signal);
  await assert.rejects(resumeTradewindExecution({ ...identity, expectedCheckpointRevision: checkpoint.revision }),
    hasCode('TRADEWIND_RECOVERY_GRAPH_INVALID'));
  assert.equal(JSON.parse(await fs.readFile(path.join(runDir, 'meta.json'), 'utf8')).status, 'crashed');
});

test('takeover preserves standalone auto mode and restores a full final event line', async t => {
  const { identity, checkpoint, runDir } = await fixture(t, 'auto');
  const previous = JSON.stringify({ timestamp, nodeId: 'agent', eventTypeId: 'agent-round-finished' });
  const trace = path.join(runDir, 'events.jsonl');
  await fs.writeFile(trace, previous);
  await resumeTradewindExecution({ ...identity, expectedCheckpointRevision: checkpoint.revision });
  assert.equal(await getActiveTradewindOrchestrator(identity)!.whenSettled(), 'done');
  assert.equal((await loadHandoffRecovery(runDir, identity))?.checkpoint.mode, 'auto');
  assert.ok((await fs.readFile(trace, 'utf8')).startsWith(`${previous}\n`));
  assert.equal((await fs.readdir(runDir)).some(name => name.startsWith('events.partial-')), false);
});
