import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteFile } from '../../shared/atomic-io.js';
import { frameworkError } from '../../shared/framework-error.js';
import type { Envelope, WorkflowGraph, WorkflowMode } from '../foundation/types/index.js';

interface RunIdentity { workflowId: string; executionId: string }

export interface HandoffOutputFact {
  envelopeId: string;
  activationId: string;
  source: string;
  content: string;
  timestamp: string;
}

export type HandoffCheckpointState =
  | { phase: 'queued'; nodeId: string; edgeId: string; envelope: Envelope; sourceStartedAt: string }
  | { phase: 'started'; nodeId: string; envelope: Envelope; startedAt: string }
  | { phase: 'completed'; nodeId: string; output: HandoffOutputFact };

export type HandoffCheckpoint = HandoffCheckpointState & RunIdentity & {
  schemaVersion: 1;
  mode: WorkflowMode;
  revision: number;
  graphHash: string;
  entryNodeId: string;
  rootEnvelopeId: string;
  updatedAt: string;
};
export type QueuedHandoffCheckpoint = Extract<HandoffCheckpoint, { phase: 'queued' }>;

const checkpointFile = 'handoff-checkpoint.json';
const independentRoundFile = 'handoff-independent-round.json';

/** A node in this workflow visits the single root exactly once. Notes are passive. */
export function handoffRecoveryPath(graph: WorkflowGraph): string[] | undefined {
  if (graph.orchestration !== 'handoff') return;
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  const entries = graph.nodes.filter(node => node.type === 'entry');
  const outputs = graph.nodes.filter(node => node.type === 'output');
  if (nodes.size !== graph.nodes.length || entries.length !== 1 || outputs.length !== 1
    || graph.nodes.some(node => !['entry', 'agent', 'output', 'note'].includes(node.type))) return;

  const next = new Map<string, string>();
  const targets = new Set<string>();
  for (const edge of graph.edges) {
    const source = nodes.get(edge.source);
    const target = nodes.get(edge.target);
    if (!source || !target) return;
    if (edge.kind === 'note' && source.type === 'note' && target.type === 'agent') continue;
    if (edge.kind !== 'handoff' || edge.rework || source.type === 'note' || target.type === 'note'
      || source.type === 'output' || target.type === 'entry' || next.has(source.id) || targets.has(target.id)) return;
    next.set(source.id, target.id);
    targets.add(target.id);
  }

  const route: string[] = [];
  const visited = new Set<string>();
  for (let node: string | undefined = entries[0].id; node !== undefined; node = next.get(node)) {
    if (visited.has(node)) return;
    visited.add(node);
    route.push(node);
  }
  return route.at(-1) === outputs[0].id && route.length === graph.nodes.filter(node => node.type !== 'note').length
    ? route : undefined;
}

export function handoffGraphHash(graph: WorkflowGraph): string {
  return createHash('sha256').update(JSON.stringify(graph)).digest('hex');
}

export async function writeHandoffCheckpoint(runDir: string, checkpoint: HandoffCheckpoint, signal: AbortSignal): Promise<void> {
  await atomicWriteFile(path.join(runDir, checkpointFile), JSON.stringify(checkpoint), signal);
}

export async function recordIndependentHandoffRound(runDir: string, identity: RunIdentity, nodeId: string,
  signal: AbortSignal): Promise<void> {
  await atomicWriteFile(path.join(runDir, independentRoundFile), JSON.stringify({ ...identity, nodeId }), signal);
}

export async function loadHandoffRecovery(runDir: string, identity: RunIdentity):
Promise<{ checkpoint: HandoffCheckpoint; graph: WorkflowGraph; blocked?: { nodeId: string } } | undefined> {
  const stat = await fs.lstat(runDir).catch(error => {
    if (missing(error)) return undefined;
    throw error;
  });
  if (!stat) return;
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw corrupt();
  const checkpoint = await readJson(path.join(runDir, checkpointFile));
  if (checkpoint === undefined) return;
  const graph = await readJson(path.join(runDir, 'graph-snapshot.json'));
  if (!isGraph(graph) || !isCheckpoint(checkpoint, graph, identity)) throw corrupt();
  const marker = await readJson(path.join(runDir, independentRoundFile));
  if (marker === undefined) return { checkpoint, graph };
  if (!record(marker) || marker.workflowId !== identity.workflowId || marker.executionId !== identity.executionId
    || typeof marker.nodeId !== 'string' || !graph.nodes.some(node => node.id === marker.nodeId && node.type === 'agent')) throw corrupt();
  return { checkpoint, graph, blocked: { nodeId: marker.nodeId } };
}

async function readJson(file: string): Promise<unknown> {
  let raw: string;
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw corrupt();
    raw = await fs.readFile(file, 'utf8');
  } catch (error) {
    if (missing(error)) return undefined;
    throw error;
  }
  try { return JSON.parse(raw); } catch (error) { throw corrupt(error); }
}

function isGraph(value: unknown): value is WorkflowGraph {
  return record(value) && value.orchestration === 'handoff' && Array.isArray(value.nodes) && Array.isArray(value.edges)
    && value.nodes.every(node => record(node) && nonempty(node.id) && nonempty(node.type)
      && typeof node.label === 'string' && record(node.config) && record(node.position))
    && value.edges.every(edge => record(edge) && nonempty(edge.id) && nonempty(edge.source) && nonempty(edge.target)
      && index(edge.sourcePort) && index(edge.targetPort))
    && new Set(value.edges.map(edge => edge.id)).size === value.edges.length;
}

function isCheckpoint(value: unknown, graph: WorkflowGraph, identity: RunIdentity): value is HandoffCheckpoint {
  const route = handoffRecoveryPath(graph);
  if (!route || !record(value) || value.schemaVersion !== 1 || (value.mode !== 'manual' && value.mode !== 'auto')
    || !index(value.revision) || value.revision === 0
    || value.workflowId !== identity.workflowId || value.executionId !== identity.executionId
    || value.graphHash !== handoffGraphHash(graph) || value.entryNodeId !== route[0]
    || !nonempty(value.rootEnvelopeId) || !date(value.updatedAt) || typeof value.nodeId !== 'string') return false;
  const position = route.indexOf(value.nodeId);
  if (position < 0) return false;
  const previous = route[position - 1];
  if (value.phase === 'completed') {
    const output = value.output;
    return position === route.length - 1 && record(output) && output.envelopeId === value.rootEnvelopeId
      && output.source === previous && nonempty(output.activationId) && typeof output.content === 'string' && date(output.timestamp);
  }
  const envelope = value.envelope;
  if (!record(envelope) || envelope.executionId !== identity.executionId || envelope.envelopeId !== value.rootEnvelopeId
    || !nonempty(envelope.activationId) || !index(envelope.portIndex) || typeof envelope.content !== 'string'
    || typeof envelope.contentType !== 'string' || typeof envelope.eventTypeId !== 'string' || !date(envelope.timestamp)
    || !validHeader(envelope.header)) return false;
  if (position === 0) return value.phase === 'started' && date(value.startedAt) && envelope.source === route[0];
  const edge = graph.edges.find(edge => edge.kind === 'handoff' && edge.source === previous && edge.target === value.nodeId);
  if (!edge || envelope.source !== previous || envelope.portIndex !== edge.targetPort || !nonempty(envelope.handoffId)
    || !nonempty(envelope.sourceActivationId) || !date(envelope.sentAt) || !date(envelope.receivedAt)) return false;
  return value.phase === 'queued' ? value.edgeId === edge.id && date(value.sourceStartedAt)
    : value.phase === 'started' && date(value.startedAt);
}

function validHeader(value: unknown): boolean {
  if (value === undefined) return true;
  if (!record(value) || (value.idempotencyKey !== undefined && typeof value.idempotencyKey !== 'string')
    || (value.loopNote !== undefined && typeof value.loopNote !== 'string')) return false;
  return value.lap === undefined || (record(value.lap) && index(value.lap.index)
    && (value.lap.total === null || index(value.lap.total)));
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function index(value: unknown): value is number { return Number.isSafeInteger(value) && Number(value) >= 0; }
function nonempty(value: unknown): value is string { return typeof value === 'string' && value.length > 0; }
function date(value: unknown): boolean { return typeof value === 'string' && Number.isFinite(Date.parse(value)); }
function missing(error: unknown): boolean { return (error as NodeJS.ErrnoException)?.code === 'ENOENT'; }
function corrupt(cause?: unknown) {
  return frameworkError({ code: 'TRADEWIND_HANDOFF_CHECKPOINT_CORRUPT', kind: 'io', source: 'tradewind.checkpoint',
    message: '信风检查点与运行图无法核对，已保留原记录', retryable: false }, { cause });
}
