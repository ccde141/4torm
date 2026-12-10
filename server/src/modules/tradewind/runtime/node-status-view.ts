import { activeMeetings } from '../../../engine/tradewind/nodes/meeting.js';
import { activeNodeRunners } from '../../../engine/tradewind/nodes/agent.js';
import { activeHumanGates } from '../../../engine/tradewind/nodes/human-gate.js';
import { getEnvelopePending, getStrictEnvelopeStatuses } from '../../../engine/tradewind/foundation/node-status-store.js';
import type { NodeOutgoingDraft, NodeRuntimeState } from '../../../engine/tradewind/execution/node-runner.js';
import {
  getActiveTradewindLoop, getActiveTradewindOrchestrator,
  isTradewindExecutionRunning,
} from '../../../services/tradewind-execution.js';
import type { TradewindExecutionIdentity } from '../../../services/tradewind-execution.js';

export function nodeStatuses(identity?: TradewindExecutionIdentity) {
  const orchestrator = getActiveTradewindOrchestrator(identity);
  const loop = getActiveTradewindLoop(identity);
  if (!isTradewindExecutionRunning(identity)) return {
    running: false, nodes: {}, outcome: orchestrator?.getOutcome() ?? null,
    executionId: orchestrator?.getExecutionId(), workflowId: orchestrator?.getWorkflowId(),
    handoff: orchestrator?.getHandoffState(),
  };
  const lap = loop?.getLapIndex();
  if (!orchestrator) return { running: true, nodes: {}, ...(lap !== undefined ? { lap } : {}) };
  const executionId = orchestrator.getExecutionId();
  const pending = getEnvelopePending(executionId);
  const strictEnvelopes = getStrictEnvelopeStatuses(executionId);
  const nodes: Record<string, {
    busy: boolean; envelopePending: boolean;
    paused?: boolean; roundSource?: NodeRuntimeState['roundSource']; runId?: string;
    outgoingDraft?: NodeOutgoingDraft;
    humanGate?: { waiting: true; envelopeContent: string; arrivedAt: number };
  }> = {};
  for (const [nodeId, runner] of activeNodeRunners) {
    if (runner.getIdentity().executionId !== executionId) continue;
    const { busy, paused, roundSource, runId } = runner.getRuntimeState();
    const outgoingDraft = runner.getOutgoingDraft();
    nodes[nodeId] = { busy, paused, roundSource, envelopePending: pending.has(nodeId),
      ...(runId ? { runId } : {}), ...(outgoingDraft ? { outgoingDraft } : {}) };
  }
  for (const [nodeId, meeting] of activeMeetings) {
    if (meeting.executionId !== executionId) continue;
    nodes[nodeId] = { busy: meeting.session.busy, envelopePending: pending.has(nodeId) };
  }
  for (const [nodeId, gate] of activeHumanGates) {
    if (gate.executionId !== executionId) continue;
    nodes[nodeId] = { busy: false, envelopePending: pending.has(nodeId),
      humanGate: { waiting: true, envelopeContent: gate.envelopeContent, arrivedAt: gate.arrivedAt } };
  }
  for (const nodeId of pending) {
    nodes[nodeId] ??= { busy: false, envelopePending: true };
  }
  return { running: true, nodes, executionId, workflowId: orchestrator.getWorkflowId(),
    handoff: orchestrator.getHandoffState(), ...(strictEnvelopes ? { strictEnvelopes } : {}),
    ...(lap !== undefined ? { lap } : {}) };
}
