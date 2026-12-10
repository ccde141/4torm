import { frameworkError } from '../../../engine/shared/framework-error.js';
import { activeNodeRunners } from '../../../engine/tradewind/nodes/agent.js';
import { isTradewindExecutionRunning } from '../../../services/tradewind-execution.js';
import { sameTradewindDataRoot } from '../../../services/tradewind-execution-registry.js';
import type { TradewindContextCommands } from '../application/context-commands.js';
import { compactScopedMeeting, resetScopedMeeting } from './meeting-control-adapter.js';

export function createTradewindContextCommands(dataDir: string): TradewindContextCommands {
  return {
    compactNode: async (input, signal) => {
      const runner = activeNodeRunners.get(input.nodeId, input.executionId);
      if (!runner || !sameTradewindDataRoot(runner.getDataDir(), dataDir)
        || !isTradewindExecutionRunning({ executionId: input.executionId, dataDir })) throw frameworkError({
        code: 'TRADEWIND_NODE_NOT_ACTIVE', kind: 'not_found',
        message: '节点尚未激活', source: 'tradewind.context', retryable: false,
      });
      return { status: 'completed', ...input, ...await runner.compact(signal) };
    },
    compactMeeting: async (input, signal) => ({
      status: 'completed', ...input, ...await compactScopedMeeting({ ...input, dataDir, requestSignal: signal }),
    }),
    resetMeeting: async (input, signal) => ({
      status: 'completed', ...input, ...await resetScopedMeeting({ ...input, dataDir, requestSignal: signal }),
    }),
  };
}
