/** Wire response for an archived workflow's recovery checkpoint. */
export type TradewindRunRecovery =
  | { state: 'queued'; canResume: boolean; revision: number; nodeId: string;
    blockReason?: 'workflow-busy' | 'not-crashed' | 'independent-node-round' }
  | { state: 'started' | 'completed'; canResume: false; revision: number; nodeId: string }
  | { state: 'unavailable'; canResume: false };
