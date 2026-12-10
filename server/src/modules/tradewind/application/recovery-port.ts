import type { TradewindStartReceipt } from './execution-commands.js';
import type { RunIdentity } from './history-port.js';
import type { TradewindRunRecovery } from '../../../shared/tradewind-run-recovery.js';

export interface TradewindContinueInput extends RunIdentity {
  expectedCheckpointRevision: number;
}

export interface TradewindRecoveryPort {
  read(input: RunIdentity): Promise<TradewindRunRecovery>;
  resume(input: TradewindContinueInput): Promise<TradewindStartReceipt>;
}
