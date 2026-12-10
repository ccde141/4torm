import type { FeatureArtifactSnapshot } from '../../../engine/collaboration/contracts.js';
import { FrameworkError } from '../../../engine/shared/framework-error.js';

export const TRADEWIND_DELEGATION_RECEIVER = {
  feature: 'tradewind',
  action: 'start_workflow',
  rejectedStart(error: unknown) {
    if (!(error instanceof FrameworkError)) return;
    const { code, kind, message, source } = error.data;
    // Both the start reservation and graph validation can reject before creating a run.
    if ((source === 'tradewind.control' && kind === 'validation' && code === 'TRADEWIND_GRAPH_INVALID')
      || (source === 'tradewind.execution' && kind === 'conflict' && code === 'TRADEWIND_EXECUTION_BUSY')) {
      return { code, message };
    }
  },
  input(workflowId: string, artifact: FeatureArtifactSnapshot, receiptId: string) {
    return {
      workflowId,
      mode: 'manual',
      entryInput: 'provided',
      initialInput: JSON.stringify({ kind: 'verified_feature_artifact', receiptId, artifact }),
    };
  },
};
