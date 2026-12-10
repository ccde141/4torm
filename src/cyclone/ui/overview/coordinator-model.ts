export type CallStatus = 'queued' | 'running' | 'waiting' | 'question' | 'delivery' | 'completed' | 'failed' | 'paused';
export type CallSource = { agentId: string; sessionId: string }
  | { feature: string; actor: { type: string; id: string }; scopeId: string };
export interface CoordinatorCall {
  id: string;
  source: CallSource;
  sourceTitle?: string;
  sourceUnavailable?: boolean;
  objective: string;
  status: CallStatus;
  createdAt: string;
  updatedAt: string;
  resourceId?: string;
  latestReport?: string;
}
export interface CoordinatorCalls {
  items: CoordinatorCall[];
  total: number;
  page: number;
  counts: { working: number; attention: number; delivered: number };
}
interface Entry { id: string; text: string; revision: number; createdAt: string; kind?: string }
export interface CoordinatorDetail extends CoordinatorCall {
  commands: Entry[];
  reports: Entry[];
  events: Entry[];
  toolResults: Array<Omit<Entry, 'text'> & { tool: string; summary: string }>;
  handoffs: Array<{ handoffId: string; status: string; revision: number; updatedAt: string;
    source: { feature: string }; target: { feature: string; resourceId: string }; message?: string }>;
  acceptance?: { timestamp: string; revision: number };
}
export const callLabels: Record<CallStatus, [string, string]> = {
  queued: ['等待统筹接手', 'Queued'], running: ['统筹处理中', 'Coordinating'],
  waiting: ['等待工作反馈', 'Awaiting work'], question: ['等待答复', 'Needs a reply'],
  delivery: ['已交付 · 待验收', 'Delivered · awaiting acceptance'], completed: ['已验收', 'Accepted'],
  failed: ['处理失败', 'Failed'], paused: ['已暂停', 'Paused'],
};
