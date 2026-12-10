/** Runtime projection only; persisted envelope/activation facts remain owned by the engine. */
export interface HandoffState {
  totalRoots: number;
  completedRoots: number;
  envelopes: Array<{ envelopeId: string; entryNodeId: string; completed: boolean }>;
  nodes: Array<{ nodeId: string; queuedEnvelopeIds: string[]; envelopeId?: string; activationId?: string; startedAt?: string;
    currentEnvelope?: { source: string; content: string; truncated?: boolean } }>;
  lastHandoffs: Array<{ envelopeId: string; activationId: string; sourceActivationId: string;
    handoffId: string; source: string; target: string; edgeId: string; sentAt: string; receivedAt: string;
    content?: string; truncated?: boolean }>;
}

export interface EnvelopeBatchPreview {
  items: Array<{ source: string; content: string; timestamp: string; portIndex?: number; truncated?: boolean }>;
  total: number;
}

export interface StrictNodeEnvelopes {
  current?: EnvelopeBatchPreview;
  previous?: EnvelopeBatchPreview;
}
