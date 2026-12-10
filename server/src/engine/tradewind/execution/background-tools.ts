import { buildBackgroundExecutionToolDefs, withBackgroundExecutionGuidance } from '../../shared/background-execution-tools.js';
import type { ToolDef } from '../../shared/tool-defs-loader.js';

export function withTradewindBackgroundTools(toolDefs: ToolDef[]): ToolDef[] {
  return [...withBackgroundExecutionGuidance(toolDefs), ...buildBackgroundExecutionToolDefs()];
}

/** The tool bridge and the controls must address the same execution owner. */
export function tradewindExecutionOwner(
  identity: { workflowId: string; executionId: string; nodeId: string }, agentId?: string,
) {
  const { workflowId, executionId, nodeId } = identity;
  const ownerId = `tradewind:${workflowId}:${executionId}:${nodeId}`;
  return { scope: 'conversation' as const, ownerId: agentId === undefined ? ownerId : `${ownerId}:${agentId}` };
}
