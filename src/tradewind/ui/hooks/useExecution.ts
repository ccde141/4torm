import { useCallback, useEffect, useRef, useState } from 'react';
import type { WorkflowMode } from '../../types';
import { requestStart, requestStop, type StartWorkflowReceipt } from '../execution-client';
import type { ExecutionPhase } from './execution-phase';
import { useExecutionCatalog } from './useExecutionCatalog';
import { useWorkflowNodeStatus, type WorkflowNodeStatus } from './useWorkflowNodeStatus';
import { inspectOperation, type CollaborationProbeItem } from '../../../api/collaboration';
import { selectWorkflowExecution, projectExecutionReceipts, type WorkflowExecutionReceipt } from '../workspace/execution-selection';
import type { HandoffState, StrictNodeEnvelopes } from '../../types/handoff';

export interface NodeStatus { busy: boolean; envelopePending: boolean }
export interface ExecutionState {
  running: boolean; executionId: string | null; workflowId: string | null;
  phase: ExecutionPhase; error: string | null; lap: number | null;
  probes: CollaborationProbeItem[];
  catalogError?: string | null;
  catalogLoading?: boolean;
  nodes: Record<string, WorkflowNodeStatus>;
  handoff?: HandoffState;
  strictEnvelopes?: Record<string, StrictNodeEnvelopes>;
}
export interface ExecutionActions {
  start: (workflowId: string, initialInput?: string, mode?: WorkflowMode, profileId?: string) => Promise<StartWorkflowReceipt | null>;
  stop: () => Promise<void>;
}
const phases: Record<CollaborationProbeItem['status'], ExecutionPhase> = {
  idle: 'idle', queued: 'running', running: 'running', waiting: 'running',
  completed: 'completed', aborted: 'stopped', failed: 'failed', crashed: 'interrupted',
};
const isRunning = (fact?: CollaborationProbeItem) => fact !== undefined && fact.phase !== 'checkpoint-recovery'
  && (fact.status === 'queued' || fact.status === 'running' || fact.status === 'waiting');

/** Current controls belong to the selected workflow; the catalog retains other runs. */
export function useExecution(editorWorkflowId: string): ExecutionState & ExecutionActions {
  const { probes, revision, error, loading, refresh, readBoundary } = useExecutionCatalog();
  const [receipts, setReceipts] = useState<Record<string, WorkflowExecutionReceipt>>({});
  const inspections = useRef(new WeakMap<WorkflowExecutionReceipt, { revision: number; pending: boolean }>());
  const [errors, setErrors] = useState<Record<string, string | null>>({});
  const current = selectWorkflowExecution(probes, editorWorkflowId, revision, receipts[editorWorkflowId]);
  const visibleRun = useRef(current); visibleRun.current = current;
  const running = isRunning(current);
  const executionId = current?.runId ?? null;
  const nodeState = useWorkflowNodeStatus(editorWorkflowId, executionId, running);
  useEffect(() => {
    setReceipts(previous => {
      const next = Object.fromEntries(Object.entries(previous).filter(([workflowId, receipt]) =>
        !probes.some(fact => !fact.parentOperationId && fact.operationId === workflowId
          && (fact.runId === receipt.probe.runId || revision > receipt.afterRevision))));
      return Object.keys(next).length === Object.keys(previous).length ? previous : next;
    });
  }, [probes, revision]);
  useEffect(() => {
    for (const [workflowId, receipt] of Object.entries(receipts)) {
      const current = probes.find(fact => !fact.parentOperationId && fact.operationId === workflowId);
      if (current && (current.runId === receipt.probe.runId || revision > receipt.afterRevision)) continue;
      if (revision <= receipt.afterRevision && !error) continue;
      if (receipt.verified && !isRunning(receipt.probe)) continue;
      const checked = inspections.current.get(receipt);
      if (checked?.pending || checked?.revision === revision || !receipt.probe.runId) continue;
      inspections.current.set(receipt, { revision, pending: true });
      const runId = receipt.probe.runId;
      void inspectOperation('tradewind', workflowId, runId, AbortSignal.timeout(5_000))
        .catch(() => undefined).then(fact => {
          setReceipts(previous => {
            if (previous[workflowId] !== receipt) return previous;
            if (fact?.operationId === workflowId && fact.runId === runId) {
              const verified = { ...receipt, probe: fact, verified: true };
              inspections.current.set(verified, { revision, pending: false });
              return { ...previous, [workflowId]: verified };
            }
            const next = { ...previous }; delete next[workflowId]; return next;
          });
        });
    }
  }, [probes, revision, error, receipts]);
  useEffect(() => {
    (window as Window & { __tw_running?: boolean }).__tw_running = running;
    return () => { (window as Window & { __tw_running?: boolean }).__tw_running = false; };
  }, [running, editorWorkflowId]);
  const start = useCallback(async (workflowId: string, initialInput?: string, mode: WorkflowMode = 'manual', profileId?: string) => {
    setErrors(previous => ({ ...previous, [workflowId]: null }));
    try {
      const data = await requestStart({ workflowId, initialInput, mode, profileId });
      const receipt: WorkflowExecutionReceipt = { afterRevision: readBoundary(), probe: {
        operationId: workflowId, title: workflowId, runId: data.executionId, status: 'queued',
      } };
      setReceipts(previous => ({ ...previous, [workflowId]: receipt }));
      void refresh(true);
      return data;
    } catch (cause) {
      setErrors(previous => ({ ...previous, [workflowId]: cause instanceof Error ? cause.message : String(cause) }));
      return null;
    }
  }, [refresh, readBoundary]);
  const stop = useCallback(async () => {
    if (!executionId || !running) return;
    try {
      const fact = await inspectOperation('tradewind', editorWorkflowId, executionId, AbortSignal.timeout(5_000));
      if (fact.operationId === editorWorkflowId && fact.runId === executionId && isRunning(fact)
        && visibleRun.current?.operationId === editorWorkflowId && visibleRun.current.runId === executionId) {
        await requestStop(executionId);
      }
    } catch (cause) { setErrors(previous => ({ ...previous, [editorWorkflowId]: cause instanceof Error ? cause.message : String(cause) })); }
    finally { await refresh(true); }
  }, [executionId, editorWorkflowId, refresh, running]);
  return { running, executionId, workflowId: current?.operationId ?? editorWorkflowId,
    phase: current?.phase === 'checkpoint-recovery' ? 'interrupted' : current ? phases[current.status] : 'idle',
    error: errors[editorWorkflowId] ?? error ?? nodeState.error ?? current?.errorMessage ?? null,
    lap: nodeState.lap, nodes: nodeState.nodes, handoff: nodeState.handoff,
    strictEnvelopes: nodeState.strictEnvelopes,
    probes: projectExecutionReceipts(probes, revision, receipts), catalogError: error, catalogLoading: loading, start, stop };
}
