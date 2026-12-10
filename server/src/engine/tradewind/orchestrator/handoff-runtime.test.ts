import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { EventBus } from '../foundation/event-bus.js';
import type { WorkflowGraph, NodeExecutor, ExecutionContext } from '../foundation/types/index.js';
import { HandoffRuntime } from './handoff-runtime.js';
import { Orchestrator } from './orchestrator.js';
import { EntryExecutor } from '../nodes/entry.js';
import { OutputExecutor } from '../nodes/output.js';
import { frameworkError } from '../../shared/framework-error.js';
import { handoffRecoveryPath, loadHandoffRecovery, type QueuedHandoffCheckpoint } from './handoff-checkpoint.js';
import { ArchiveManager } from './archive-manager.js';

function graph(): WorkflowGraph {
  return { orchestration: 'handoff', nodes: ['first', 'second', 'worker', 'reviewer', 'output'].map(id => ({
    id, type: id === 'first' || id === 'second' ? 'entry' : id === 'output' ? 'output' : 'agent',
    label: id, config: { initialEnvelope: id }, position: { x: 0, y: 0 },
  })), edges: [['first', 'worker'], ['second', 'worker'], ['worker', 'reviewer'], ['reviewer', 'worker'], ['reviewer', 'output']]
    .map(([source, target]) => ({ id: `${source}-${target}`, source, target, sourcePort: 0, targetPort: 0, kind: 'handoff' })) };
}

const recoveryIdentity = { workflowId: 'wf-recovery', executionId: 'exec-recovery' };

async function recoveryFixture(root: string) {
  const nodes = ['entry', 'a', 'b', 'output'];
  const definition: WorkflowGraph = { orchestration: 'handoff', nodes: nodes.map(id => ({ id,
    type: id === 'entry' || id === 'output' ? id : 'agent', label: id, config: {}, position: { x: 0, y: 0 } })),
    edges: nodes.slice(1).map((target, offset) => ({ id: `edge-${target}`, kind: 'handoff',
      source: nodes[offset], target, sourcePort: 0, targetPort: 0 })) };
  await fs.writeFile(path.join(root, 'graph-snapshot.json'), JSON.stringify(definition));
  const open = (resume?: QueuedHandoffCheckpoint) => {
    const controller = new AbortController();
    const events = new EventBus(path.join(root, 'events.jsonl'), true);
    const runtime = new HandoffRuntime({ ...recoveryIdentity, graph: definition, runDir: root,
      eventBus: events, signal: controller.signal, resume });
    return { runtime, events, controller };
  };
  return { definition, open, read: () => loadHandoffRecovery(root, recoveryIdentity) };
}

async function startA(runtime: HandoffRuntime) {
  await runtime.wait('entry');
  await runtime.send('entry', 'original input', 'handoff');
  await runtime.wait('a');
}

test('checkpoint before A handoff retains the uncertain activation and blocks a queued restore', async () => temporary(async root => {
  const fixture = await recoveryFixture(root);
  const first = fixture.open();
  await startA(first.runtime);
  first.controller.abort();
  const recovered = await fixture.read();
  assert.equal(recovered?.checkpoint.phase, 'started');
  assert.equal(recovered?.checkpoint.nodeId, 'a');
  assert.equal(recovered?.checkpoint.revision, 3);
}));

test('checkpoint committed before enqueue restores the same B input without running A again', async () => temporary(async root => {
  const fixture = await recoveryFixture(root);
  const first = fixture.open();
  await startA(first.runtime);
  const emit = first.events.emit.bind(first.events);
  first.events.emit = event => event.eventTypeId === 'handoff-received' && event.nodeId === 'b'
    ? Promise.reject(new Error('crash after handoff checkpoint, before enqueue')) : emit(event);
  const header = { idempotencyKey: 'stable-key', loopNote: 'sealed header' };
  await assert.rejects(first.runtime.send('a', 'sealed output from A', 'handoff', header, { targetNodeId: 'b' }), /before enqueue/);
  assert.deepEqual(first.runtime.snapshot().nodes.find(node => node.nodeId === 'b')?.queuedEnvelopeIds, []);
  first.controller.abort();

  const recovered = await fixture.read();
  const queued = recovered?.checkpoint;
  assert.equal(queued?.phase, 'queued');
  if (!queued || queued.phase !== 'queued') assert.fail('queued checkpoint missing');
  const next = fixture.open(queued);
  await assert.rejects(next.runtime.wait('entry'), /不能重复产生/);
  assert.deepEqual(next.runtime.snapshot().nodes.find(node => node.nodeId === 'a')?.queuedEnvelopeIds, []);
  const [envelope] = await next.runtime.wait('b');
  assert.deepEqual(envelope, queued.envelope);
  assert.equal(envelope.content, 'sealed output from A');
  assert.deepEqual(envelope.header, header);
  assert.deepEqual(next.runtime.snapshot().nodes.find(node => node.nodeId === 'b')?.queuedEnvelopeIds, []);
  await assert.rejects(next.runtime.wait('b'), /上一封/);
  await next.runtime.send('b', 'accepted once', 'handoff', undefined, { targetNodeId: 'output' });
  const [output] = await next.runtime.wait('output');
  assert.equal(await next.runtime.finishOutput('output', output), true);
  assert.equal((await fixture.read())?.checkpoint.phase, 'completed');
  const delivered = JSON.parse(await fs.readFile(path.join(root, 'output.json'), 'utf8'));
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].envelopeId, queued.rootEnvelopeId);
  const facts = (await fs.readFile(path.join(root, 'events.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(facts.filter(fact => fact.nodeId === 'a' && fact.eventTypeId === 'activation-started').length, 1);
  assert.equal(facts.filter(fact => fact.nodeId === 'b' && fact.eventTypeId === 'activation-started').length, 1);
  assert.equal(facts.find(fact => fact.nodeId === 'b' && fact.eventTypeId === 'activation-started').payload.resumedFromRevision, queued.revision);
}));

test('checkpoint after B claim holds the original activation for verification', async () => temporary(async root => {
  const fixture = await recoveryFixture(root);
  const first = fixture.open();
  await startA(first.runtime);
  await first.runtime.send('a', 'a completed', 'handoff', undefined, { targetNodeId: 'b' });
  const [envelope] = await first.runtime.wait('b');
  first.controller.abort();
  const checkpoint = (await fixture.read())?.checkpoint;
  assert.equal(checkpoint?.phase, 'started');
  if (!checkpoint || checkpoint.phase !== 'started') assert.fail('started checkpoint missing');
  assert.equal(checkpoint.nodeId, 'b');
  assert.equal(checkpoint.envelope.activationId, envelope.activationId);
}));

test('independent node rounds remain visible beside an otherwise queued checkpoint', async () => temporary(async root => {
  const fixture = await recoveryFixture(root);
  const first = fixture.open();
  await startA(first.runtime);
  await first.runtime.markIndependentRound('b');
  await first.runtime.markIndependentRound('a');
  await first.runtime.send('a', 'formal handoff', 'handoff', undefined, { targetNodeId: 'b' });
  first.controller.abort();
  const recovered = await fixture.read();
  assert.equal(recovered?.checkpoint.phase, 'queued');
  assert.deepEqual(recovered?.blocked, { nodeId: 'b' });
}));

test('checkpoint after final output commit keeps exactly one delivery even when its event is interrupted', async () => temporary(async root => {
  const runsRoot = path.join(root, 'runs');
  const runDir = path.join(runsRoot, recoveryIdentity.workflowId, recoveryIdentity.executionId);
  const archive = new ArchiveManager(runDir, recoveryIdentity.executionId, recoveryIdentity.workflowId);
  await archive.writeStart();
  const fixture = await recoveryFixture(runDir);
  const first = fixture.open();
  await startA(first.runtime);
  await first.runtime.send('a', 'a completed', 'handoff', undefined, { targetNodeId: 'b' });
  await first.runtime.wait('b');
  await first.runtime.send('b', 'final result', 'handoff', undefined, { targetNodeId: 'output' });
  const [envelope] = await first.runtime.wait('output');
  const emit = first.events.emit.bind(first.events);
  first.events.emit = event => event.eventTypeId === 'envelope-completed'
    ? Promise.reject(new Error('crash after output commit')) : emit(event);
  await assert.rejects(first.runtime.finishOutput('output', envelope), /after output commit/);
  first.controller.abort();
  const checkpoint = (await fixture.read())?.checkpoint;
  assert.equal(checkpoint?.phase, 'completed');
  if (!checkpoint || checkpoint.phase !== 'completed') assert.fail('completed checkpoint missing');
  const outputFile = path.join(runDir, 'output.json');
  assert.deepEqual(JSON.parse(await fs.readFile(outputFile, 'utf8')), [checkpoint.output]);
  // A completed checkpoint can have landed before the output projection was materialized.
  await fs.unlink(outputFile);
  assert.equal(await ArchiveManager.healCrashed(runsRoot), 0);
  assert.equal((await ArchiveManager.readMeta(runDir, recoveryIdentity)).status, 'done');
  assert.equal(await ArchiveManager.healCrashed(runsRoot), 0);
  assert.deepEqual(JSON.parse(await fs.readFile(outputFile, 'utf8')), [checkpoint.output]);
}));

test('checkpoint recovery rejects a different graph and leaves multi-root graphs unchanged', async () => temporary(async root => {
  assert.equal(handoffRecoveryPath(graph()), undefined);
  const fixture = await recoveryFixture(root);
  assert.equal(await fixture.read(), undefined);
  const run = fixture.open();
  await startA(run.runtime);
  fixture.definition.nodes[0].label = 'different pinned graph';
  await fs.writeFile(path.join(root, 'graph-snapshot.json'), JSON.stringify(fixture.definition));
  await assert.rejects(fixture.read(), /与运行图无法核对/);
}));
async function temporary(action: (root: string) => Promise<void>) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-handoff-'));
  try { await action(root); } finally { await fs.rm(root, { recursive: true, force: true }); }
}

test('live and archived transfer previews use the sealed envelope without truncating delivery', async () => temporary(async root => {
  const controller = new AbortController();
  const eventsFile = path.join(root, 'events.jsonl');
  const runtime = new HandoffRuntime({ graph: graph(), executionId: 'exec', runDir: root,
    eventBus: new EventBus(eventsFile, true), signal: controller.signal });
  const prefix = '甲'.repeat(3_999);
  const content = `${prefix}📨尾`;
  await runtime.wait('first');
  await runtime.send('first', content, 'handoff');
  const [envelope] = await runtime.wait('worker');
  assert.equal(envelope.content, content);
  const active = runtime.snapshot().nodes.find(item => item.nodeId === 'worker');
  assert.deepEqual(active?.currentEnvelope, { source: 'first', content: prefix, truncated: true });

  await runtime.send('worker', 'sealed reply', 'handoff', undefined, { targetNodeId: 'reviewer' });
  const after = runtime.snapshot();
  assert.equal(after.nodes.find(item => item.nodeId === 'worker')?.currentEnvelope, undefined);
  const incoming = after.lastHandoffs.find(item => item.handoffId === envelope.handoffId);
  assert.equal(incoming?.target, 'worker');
  assert.equal(incoming?.activationId, envelope.activationId);
  assert.equal(incoming?.content, prefix);
  assert.equal(incoming?.truncated, true);
  assert.equal(after.lastHandoffs.at(-1)?.content, 'sealed reply');
  const facts = (await fs.readFile(eventsFile, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  const received = facts.find(item => item.eventTypeId === 'handoff-received' && item.payload.handoffId === envelope.handoffId);
  const sent = facts.find(item => item.eventTypeId === 'handoff-sent' && item.payload.handoffId === envelope.handoffId);
  assert.equal(received.payload.content, prefix);
  assert.equal(received.payload.truncated, true);
  assert.equal(sent.payload.content, undefined);
  controller.abort();
}));

test('双入口 FIFO、返工保持 root、不分裂，全部逐封输出后才完成', async () => temporary(async root => {
  const abort = new AbortController();
  const events = new EventBus(path.join(root, 'events.jsonl'), true);
  const runtime = new HandoffRuntime({ graph: graph(), executionId: 'exec', runDir: root, eventBus: events, signal: abort.signal });
  for (const entry of ['first', 'second']) {
    await runtime.wait(entry);
    await runtime.send(entry, entry, 'handoff');
  }
  const [a] = await runtime.wait('worker');
  assert.equal(a.content, 'first');
  assert.equal(runtime.snapshot().nodes.find(node => node.nodeId === 'worker')!.queuedEnvelopeIds.length, 1);
  await assert.rejects(runtime.wait('worker'), /上一封/);
  await assert.rejects(runtime.send('worker', 'bad', 'handoff', undefined, { targetNodeId: 'output' }), /合法路线/);
  await runtime.send('worker', 'first-review', 'handoff', undefined, { targetNodeId: 'reviewer' });
  const [reviewA] = await runtime.wait('reviewer');
  await runtime.send('reviewer', 'first-rework', 'handoff', undefined, { edgeId: 'reviewer-worker' });
  const [b] = await runtime.wait('worker');
  assert.equal(b.content, 'second');
  assert.notEqual(a.envelopeId, b.envelopeId);
  await runtime.send('worker', 'second-done', 'handoff', undefined, { targetNodeId: 'reviewer' });
  const [reviewB] = await runtime.wait('reviewer');
  await runtime.send('reviewer', 'second-done', 'handoff', undefined, { targetNodeId: 'output' });
  const [outputB] = await runtime.wait('output');
  assert.equal(await runtime.finishOutput('output', outputB), false);
  const [reworkA] = await runtime.wait('worker');
  assert.equal(reworkA.envelopeId, a.envelopeId);
  assert.notEqual(reworkA.activationId, a.activationId);
  assert.equal(reviewA.envelopeId, reworkA.envelopeId);
  assert.equal(reviewB.envelopeId, b.envelopeId);
  await runtime.send('worker', 'first-fixed', 'handoff', undefined, { targetNodeId: 'reviewer' });
  await runtime.wait('reviewer');
  await runtime.send('reviewer', 'first-fixed', 'handoff', undefined, { targetNodeId: 'output' });
  const [outputA] = await runtime.wait('output');
  assert.equal(await runtime.finishOutput('output', outputA), true);
  const outputs = JSON.parse(await fs.readFile(path.join(root, 'output.json'), 'utf8'));
  assert.equal(new Set(outputs.map((item: { envelopeId: string }) => item.envelopeId)).size, 2);
  const facts = (await fs.readFile(path.join(root, 'events.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.ok(facts.every(item => item.payload.envelopeId && item.payload.activationId));
  assert.ok(facts.filter(item => item.eventTypeId === 'handoff-received').every(item =>
    item.payload.handoffId && item.payload.sentAt && item.payload.receivedAt && item.payload.source && item.payload.target));
  assert.equal(facts.filter(item => item.eventTypeId === 'envelope-completed').length, 2);
  abort.abort();
}));

test('事件提交失败不投递，停止拒绝等待且不创建完成事实', async () => temporary(async root => {
  const abort = new AbortController();
  const eventsFile = path.join(root, 'events.jsonl');
  const events = new EventBus(eventsFile, true);
  const runtime = new HandoffRuntime({ graph: graph(), executionId: 'exec', runDir: root, eventBus: events, signal: abort.signal });
  await runtime.wait('first');
  await fs.rm(eventsFile);
  await fs.mkdir(eventsFile);
  await assert.rejects(runtime.send('first', 'never-deliver', 'handoff'));
  assert.equal(runtime.snapshot().nodes.find(node => node.nodeId === 'worker')!.queuedEnvelopeIds.length, 0);
  const waiting = runtime.wait('reviewer');
  abort.abort();
  await assert.rejects(waiting, error => (error as Error).name === 'BufferAbortError');
  await assert.rejects(events.flush());
}));

function worker(execute: (context: ExecutionContext) => Promise<void>): NodeExecutor {
  return { type: 'agent', category: 'ai', label: 'worker', inputKinds: ['work'], outputKinds: ['handoff'],
    events: [], configSchema: () => ({}), validateConfig: () => true, execute };
}

test('真实 Orchestrator 条件交接可双入口走完，严格执行仍保留既有汇合语义', async () => temporary(async root => {
  const seen: string[] = [];
  const agent = worker(async context => {
    while (!context.signal.aborted) {
      const inputs = await context.waitForInputs();
      seen.push(`${context.nodeId}:${inputs.length}`);
      await context.sendHandoff(inputs.map(item => item.content).join('+'), 'handoff', undefined, undefined,
        { targetNodeId: context.nodeId === 'worker' ? 'reviewer' : 'output' });
    }
  });
  const executors = new Map<string, NodeExecutor>([['entry', new EntryExecutor()], ['output', new OutputExecutor()], ['agent', agent]]);
  const runtime = new Orchestrator({ graph: graph(), dataDir: root, workflowId: 'wf-handoff', executors });
  await runtime.start();
  assert.equal(await runtime.whenSettled(), 'done');
  assert.deepEqual(seen.filter(item => item.startsWith('worker')), ['worker:1', 'worker:1']);
  assert.equal(JSON.parse(await fs.readFile(path.join(runtime.getRunDir(), 'output.json'), 'utf8')).length, 2);
  const strict = graph(); strict.orchestration = 'strict';
  strict.edges = strict.edges.filter(edge => edge.id !== 'reviewer-worker');
  seen.length = 0;
  const old = new Orchestrator({ graph: strict, dataDir: root, workflowId: 'wf-strict', executors });
  await old.start(); assert.equal(await old.whenSettled(), 'done');
  assert.ok(seen.includes('worker:2'));
}));

test('非法交接真实失败，人工停止不伪造出口', async () => temporary(async root => {
  const executors = new Map<string, NodeExecutor>([['entry', new EntryExecutor()], ['output', new OutputExecutor()],
    ['agent', worker(async context => { await context.waitForInputs(); await context.sendHandoff('bad', 'handoff', undefined, undefined, { targetNodeId: 'missing' }); })]]);
  const failed = new Orchestrator({ graph: graph(), dataDir: root, workflowId: 'wf-fail', executors });
  await failed.start(); assert.equal(await failed.whenSettled(), 'error');
  assert.equal(JSON.parse(await fs.readFile(path.join(failed.getRunDir(), 'meta.json'), 'utf8')).status, 'error');
  executors.set('agent', worker(async context => {
    await context.waitForInputs();
    await new Promise<void>(resolve => context.signal.addEventListener('abort', () => resolve(), { once: true }));
  }));
  const stopped = new Orchestrator({ graph: graph(), dataDir: root, workflowId: 'wf-stop', executors });
  await stopped.start(); await stopped.stop(); assert.equal(await stopped.whenSettled(), 'stopped');
  await assert.rejects(fs.access(path.join(stopped.getRunDir(), 'output.json')));
}));

test('全部结果已交付但最终事实写入失败时，内存与 meta 均不能伪装成功', async () => temporary(async root => {
  const definition = graph();
  definition.nodes = definition.nodes.filter(node => node.type !== 'agent');
  definition.edges = definition.edges.filter(edge => edge.source === 'first' || edge.source === 'second')
    .map(edge => ({ ...edge, target: 'output' }));
  const executors = new Map<string, NodeExecutor>([['entry', new EntryExecutor()], ['output', new OutputExecutor()]]);
  const execution = new Orchestrator({ graph: definition, dataDir: root, workflowId: 'wf-fact-failure', executors });
  const bus = execution.getEventBus();
  const emit = bus.emit.bind(bus);
  bus.emit = event => event.eventTypeId === 'workflow-end' ? Promise.reject(frameworkError({
    code: 'TRADEWIND_EVENT_WRITE_FAILED', kind: 'io', message: '注入最终事实提交失败',
    source: 'test', retryable: false,
  })) : emit(event);
  await execution.start();
  assert.equal(await execution.whenSettled(), 'error');
  assert.equal(execution.getFailure()?.data.code, 'TRADEWIND_EVENT_WRITE_FAILED');
  const meta = JSON.parse(await fs.readFile(path.join(execution.getRunDir(), 'meta.json'), 'utf8'));
  assert.equal(meta.status, 'error');
  assert.equal(meta.errorCode, 'TRADEWIND_EVENT_WRITE_FAILED');
  assert.equal(JSON.parse(await fs.readFile(path.join(execution.getRunDir(), 'output.json'), 'utf8')).length, 2);
}));
