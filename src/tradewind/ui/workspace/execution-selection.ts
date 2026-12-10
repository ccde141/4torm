import type { CollaborationProbeItem } from '../../../api/collaboration';

export interface WorkflowExecutionReceipt {
  probe: CollaborationProbeItem;
  afterRevision: number;
  verified?: boolean;
}

export function selectWorkflowExecution(
  probes: CollaborationProbeItem[], workflowId: string, revision: number, receipt?: WorkflowExecutionReceipt,
): CollaborationProbeItem | undefined {
  const fact = probes.find(item => !item.parentOperationId && item.operationId === workflowId);
  if (receipt?.probe.operationId === workflowId && receipt.probe.runId !== fact?.runId
    && !(fact && revision > receipt.afterRevision)
    && (receipt.verified || revision <= receipt.afterRevision)) return receipt.probe;
  return fact;
}

/** Preserve a newer observed run and its children as soon as a post-start snapshot confirms it. */
export function projectExecutionReceipts(probes: CollaborationProbeItem[], revision: number,
  receipts: Record<string, WorkflowExecutionReceipt>) {
  const visible = Object.entries(receipts).flatMap(([workflowId, receipt]) =>
    selectWorkflowExecution(probes, workflowId, revision, receipt) === receipt.probe ? [receipt.probe] : []);
  const replacing = new Set(visible.map(item => item.operationId));
  return [...probes.filter(item => !replacing.has(item.parentOperationId ?? item.operationId)), ...visible];
}
