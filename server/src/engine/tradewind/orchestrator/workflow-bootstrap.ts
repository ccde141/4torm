/** 启动准备只组装运行资源；节点激活由编排器在接管归档实例后显式执行。 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { WorkflowGraph, WorkflowNode, NodeExecutor, WorkflowMode } from '../foundation/types';
import { BUILTIN_EVENT_IDS } from '../foundation/types';
import { InputBuffer } from '../foundation/input-buffer';
import { EnvelopeRouter, countWorkInputs } from '../foundation/envelope-router';
import type { EventBus } from '../foundation/event-bus';
import { activeNodeRunners } from '../nodes/agent';
import { beginAgentActivity, type AgentActivityHandle } from '../../shared/agent-activity.js';
import { atomicWriteFile } from '../../shared/atomic-io.js';
import { frameworkError } from '../../shared/framework-error.js';
import { initContactRegistry } from '../execution/contact-registry';
import { ContextBuilder } from './context-builder';
import { NodeActivator } from './node-activator';
import { ArchiveManager, type ExecutionMeta } from './archive-manager';
import type { LoopContext, OrchestratorResume } from './orchestrator';
import { HandoffRuntime } from './handoff-runtime.js';
import { HandoffOutputExecutor } from './handoff-output.js';
import { handoffRecoveryPath } from './handoff-checkpoint.js';
import { tradewindWorkspaceDir } from '../../../services/data-paths.js';

interface WorkflowBootstrapInput {
  executionId: string;
  workflowId: string;
  runDir: string;
  dataDir: string;
  graph: WorkflowGraph;
  mode: WorkflowMode;
  initialInput: string;
  loopContext?: LoopContext;
  trigger?: ExecutionMeta['trigger'];
  resume?: OrchestratorResume;
  executors: Map<string, NodeExecutor>;
  nodes: Map<string, WorkflowNode>;
  inputBuffers: Map<string, InputBuffer>;
  agentActivities: Map<string, AgentActivityHandle>;
  eventBus: EventBus;
  signal: AbortSignal;
  onToken: (nodeId: string, chunk: string) => void;
  onDone: (nodeId: string) => void;
  onError: (nodeId: string, error: Error) => void;
  onArchive: (archive: ArchiveManager) => void;
}

interface PreparedWorkflowExecution {
  archive: ArchiveManager;
  handoff?: HandoffRuntime;
  settle(): Promise<void>;
  activate(): void;
}

export async function prepareWorkflowExecution(
  input: WorkflowBootstrapInput,
): Promise<PreparedWorkflowExecution> {
  // 顺序与原编排器一致：工作区 → buffer/router/context/activator → meta → 快照 → 活动与联系表。
  await fs.mkdir(tradewindWorkspaceDir(input.dataDir, input.workflowId), { recursive: true });
  assertPreparing(input);
  prepareBuffers(input);
  const resumedNodes = resumeNodes(input);
  const activateQueued = (nodeId: string) => {
    if (!input.signal.aborted && resumedNodes?.has(nodeId)) activateNode(input, activator, nodeId);
  };
  const handoff = input.graph.orchestration === 'handoff' ? new HandoffRuntime({
    graph: input.graph, executionId: input.executionId, runDir: input.runDir,
    eventBus: input.eventBus, signal: input.signal, mode: input.mode,
    workflowId: input.loopContext ? undefined : input.workflowId,
    ...(input.resume ? { resume: input.resume.checkpoint, onQueued: activateQueued } : {}),
  }) : undefined;
  const activator = createActivator(input, handoff);
  const archive = new ArchiveManager(input.runDir, input.executionId, input.workflowId, input.trigger, input.mode);
  // 准备阶段也交给生命周期持有，保持外部 stop 对已准备归档的可见性。
  input.onArchive(archive);
  if (!input.resume) {
    await archive.writeStart();
    assertPreparing(input);
    await saveGraphSnapshot(input);
  }
  assertPreparing(input);
  registerActivities(input, resumedNodes);
  registerContacts(input);
  const notes = noteContents(input);
  const downstream = downstreamLabels(input);
  if (input.resume) await archive.writeResume(input.resume.meta);
  return { archive, handoff, settle: () => activator.whenIdle(),
    activate: () => {
      configureNodes(input, notes, downstream);
      if (input.resume) activateQueued(input.resume.checkpoint.nodeId);
      else for (const node of input.graph.nodes) activateNode(input, activator, node.id);
    } };
}

function resumeNodes(input: WorkflowBootstrapInput): Set<string> | undefined {
  if (!input.resume) return undefined;
  const path = handoffRecoveryPath(input.graph);
  const from = path?.indexOf(input.resume.checkpoint.nodeId) ?? -1;
  if (input.mode !== input.resume.checkpoint.mode || input.loopContext || !path || from < 1) {
    throw frameworkError({ code: 'TRADEWIND_RECOVERY_UNAVAILABLE', kind: 'conflict',
      message: '信风运行没有可继续的交接位置', source: 'tradewind.execution', retryable: false });
  }
  return new Set(path.slice(from));
}

function assertPreparing(input: WorkflowBootstrapInput): void {
  if (!input.signal.aborted) return;
  const error = new Error('工作流启动已停止');
  error.name = 'AbortError';
  throw error;
}

function prepareBuffers(input: WorkflowBootstrapInput): void {
  const workCounts = countWorkInputs(input.graph.edges);
  for (const node of input.graph.nodes) {
    input.inputBuffers.set(node.id, new InputBuffer(workCounts.get(node.id) ?? 0));
  }
}

function createActivator(input: WorkflowBootstrapInput, handoff?: HandoffRuntime): NodeActivator {
  const router = new EnvelopeRouter(input.graph.edges, input.inputBuffers);
  const builder = new ContextBuilder({
    executionId: input.executionId, workflowId: input.workflowId,
    runDir: input.runDir, dataDir: input.dataDir, mode: input.mode,
    nodes: input.nodes, inputBuffers: input.inputBuffers, router,
    eventBus: input.eventBus, signal: input.signal, onToken: input.onToken,
    handoff,
  });
  const nodeTypes = new Map(input.graph.nodes.map(node => [node.id, node.type]));
  return new NodeActivator({
    nodeTypes,
    getExecutor: type => {
      if (handoff && type === 'output') return new HandoffOutputExecutor(handoff);
      const executor = input.executors.get(type);
      if (!executor) throw new Error(`No executor for type: ${type}`);
      return executor;
    },
    buildContext: nodeId => builder.buildBase(nodeId),
    onDone: input.onDone, onError: input.onError,
  });
}

async function saveGraphSnapshot(input: WorkflowBootstrapInput): Promise<void> {
  const file = path.join(input.runDir, 'graph-snapshot.json');
  const data = JSON.stringify(input.graph, null, 2);
  if (input.graph.orchestration === 'handoff') {
    await atomicWriteFile(file, data, input.signal);
    return;
  }
  try {
    await fs.writeFile(file, data);
  } catch { /* 保留旧严格流图快照的尽力记录语义。 */ }
}

function registerActivities(input: WorkflowBootstrapInput, resumedNodes?: ReadonlySet<string>): void {
  // 外层持有同一 Map，准备失败时也能释放已经登记的 Agent 活动。
  for (const node of input.graph.nodes) {
    if (node.type !== 'agent' || (resumedNodes && !resumedNodes.has(node.id))) continue;
    const agentId = (node.config as { agentId?: string }).agentId;
    if (!agentId || input.agentActivities.has(agentId)) continue;
    input.agentActivities.set(agentId, beginAgentActivity(agentId, 'tradewind'));
  }
}

function registerContacts(input: WorkflowBootstrapInput): void {
  const labels: Record<string, string> = {};
  for (const node of input.graph.nodes) labels[node.id] = node.label || node.id;
  initContactRegistry(labels, activeNodeRunners, input.executionId);
}

function noteContents(input: WorkflowBootstrapInput): Map<string, string[]> {
  const notes = new Map<string, string[]>();
  for (const edge of input.graph.edges) {
    if (edge.kind !== 'note') continue;
    const source = input.nodes.get(edge.source);
    if (!source || source.type !== 'note') continue;
    const content = (source.config as { content?: string }).content;
    if (!content) continue;
    const list = notes.get(edge.target) ?? [];
    list.push(content);
    notes.set(edge.target, list);
  }
  return notes;
}

function downstreamLabels(input: WorkflowBootstrapInput): Map<string, string[]> {
  // 只给直接下游的 label，保持原信封交接语义，不把完整工作图塞进节点上下文。
  const downstream = new Map<string, string[]>();
  for (const edge of input.graph.edges) {
    if (edge.kind !== 'handoff') continue;
    const target = input.nodes.get(edge.target);
    if (!target) continue;
    const list = downstream.get(edge.source) ?? [];
    list.push(target.label || target.id);
    downstream.set(edge.source, list);
  }
  return downstream;
}

function configureNodes(
  input: WorkflowBootstrapInput,
  notes: Map<string, string[]>, downstream: Map<string, string[]>,
): void {
  // Entry 的 buffer 无入线立即就绪；其他节点保持等待信封到齐。
  for (const node of input.graph.nodes) {
    if (node.type === 'entry') {
      node.config._initialInput = input.initialInput;
      if (input.loopContext) node.config._loopContext = input.loopContext;
    }
    node.config._nodeLabel = node.label;
    const note = notes.get(node.id);
    if (note) node.config._notes = note;
    const labels = downstream.get(node.id);
    if (labels?.length) node.config._downstreamLabels = labels;
  }
}

function activateNode(input: WorkflowBootstrapInput, activator: NodeActivator, nodeId: string): void {
  void input.eventBus.emit({ timestamp: new Date().toISOString(),
    nodeId, eventTypeId: BUILTIN_EVENT_IDS.NODE_ACTIVATE }).catch(error => input.onError(nodeId, error as Error));
  activator.activate(nodeId);
}
