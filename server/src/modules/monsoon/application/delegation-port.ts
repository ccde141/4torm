export interface MonsoonDelegationOwner { agentId: string; sessionId: string }

export interface MonsoonDelegationReport {
  id: string;
  delegationId: string;
  feature: string;
  handoffId?: string;
  /** Deliverable revision; may be newer than the report's creation if it was paused. */
  revision: number;
  kind: 'information' | 'question' | 'delivery' | 'failure';
  text: string;
  receiptIds: readonly string[];
  sender?: { readonly role: 'coordinator'; readonly agentId: string };
}

export interface MonsoonDelegationUpdate {
  wake: boolean;
  /** Progress updates refresh the view without resuming the model. */
  progress?: MonsoonDelegationReport;
}

export interface MonsoonDelegationPort {
  snapshot(owner: MonsoonDelegationOwner): Promise<{
    outstanding: boolean;
    reports: readonly MonsoonDelegationReport[];
  }>;
  subscribe(owner: MonsoonDelegationOwner, listener: (update: MonsoonDelegationUpdate) => void): () => void;
  acknowledge(owner: MonsoonDelegationOwner, delegationId: string, revision: number): Promise<unknown>;
}
