import { frameworkError } from '../../../engine/shared/framework-error.js';
import { readTradewindRunRecovery, resumeTradewindExecution } from '../../../services/tradewind-execution.js';
import type { RunIdentity } from '../application/history-port.js';
import type { TradewindRecoveryPort } from '../application/recovery-port.js';
import type { TradewindRunRecovery } from '../../../shared/tradewind-run-recovery.js';

export function createTradewindRecoveryPort(dataDir: string): TradewindRecoveryPort {
  return {
    read: identity => readTradewindRecoveryFact(dataDir, identity),
    resume: input => resumeTradewindExecution({ dataDir, ...input }),
  };
}

export async function readTradewindRecoveryFact(dataDir: string, identity: RunIdentity): Promise<TradewindRunRecovery> {
  const { state, canResume, revision, nodeId, blockReason } = await readTradewindRunRecovery({ dataDir, ...identity });
  if (state === 'unavailable') return { state, canResume: false };
  if (typeof revision !== 'number' || !nodeId) throw frameworkError({
    code: 'TRADEWIND_RECOVERY_ARCHIVE_INVALID', kind: 'io', message: '运行检查点缺少版本或节点标识',
    source: 'tradewind.recovery', retryable: false,
  });
  return state === 'queued'
    ? { state, canResume, revision, nodeId, ...(blockReason ? { blockReason } : {}) }
    : { state, canResume: false, revision, nodeId };
}
