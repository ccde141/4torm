import type { FeatureModule } from '../../../engine/collaboration/contracts.js';
import { createTradewindRuntimeSource } from '../runtime/execution-adapter.js';
import { createTradewindModule } from './module.js';
import { createTradewindCommands } from '../runtime/control-adapter.js';
import { createTradewindDesignPort } from '../runtime/design-adapter.js';
import { createTradewindWorkflowAdmin } from '../runtime/workflow-admin.js';
import { createTradewindMeetingCommands } from '../runtime/meeting-control-adapter.js';
import { createTradewindWorkflowStore } from '../runtime/workflow-store.js';
import { createTradewindWorkflowWrites } from '../runtime/workflow-writes.js';
import { createTradewindRecordPort } from '../runtime/record-adapter.js';
import { createTradewindReadPort } from '../runtime/read-adapter.js';
import { createTradewindEventPort } from '../runtime/event-adapter.js';
import { createTradewindHistoryPort } from '../runtime/history-adapter.js';
import { createTradewindValidationPort } from '../runtime/validation-adapter.js';
import { withTradewindToolImages } from '../runtime/tool-images.js';
import { createTradewindRecoveryPort } from '../runtime/recovery-adapter.js';
import { readRunOutputSummary } from '../runtime/history-archives.js';
import { createTradewindOverview } from '../application/overview.js';
import { createTradewindContextCommands } from '../runtime/context-control-adapter.js';

export interface TradewindFeatureOptions { dataDir: string }
export interface TradewindFeature {
  module: FeatureModule;
  recentRuns: ReturnType<typeof createTradewindOverview>;
}

export function createTradewindFeature(options: TradewindFeatureOptions): TradewindFeature {
  const store = createTradewindWorkflowStore(options.dataDir);
  const writes = createTradewindWorkflowWrites(store);
  const history = createTradewindHistoryPort(options.dataDir);
  const recovery = createTradewindRecoveryPort(options.dataDir);
  return { recentRuns: createTradewindOverview(store, history, recovery, identity => readRunOutputSummary(options.dataDir, identity)),
    module: withTradewindToolImages(createTradewindModule({
    source: createTradewindRuntimeSource(options.dataDir, store),
    commands: createTradewindCommands(options.dataDir, store),
    contextCommands: createTradewindContextCommands(options.dataDir),
    design: createTradewindDesignPort(options.dataDir, store, writes),
    workflowAdmin: createTradewindWorkflowAdmin(options.dataDir, undefined, store, writes),
    meetingCommands: createTradewindMeetingCommands(options.dataDir),
    records: createTradewindRecordPort(options.dataDir),
    reads: createTradewindReadPort(options.dataDir),
    events: createTradewindEventPort(options.dataDir),
    history,
    validation: createTradewindValidationPort(options.dataDir, store),
    recovery,
  }), options.dataDir) };
}
