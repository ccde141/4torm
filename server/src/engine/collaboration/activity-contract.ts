export const COLLABORATION_ACTIVITY_STAGES = [
  'dispatched', 'progress', 'question', 'delivery', 'failure', 'accepted',
] as const;
export type CollaborationActivityStage = typeof COLLABORATION_ACTIVITY_STAGES[number];

export const COLLABORATION_ACTIVITY_ROLES = ['agent', 'coordinator', 'framework'] as const;
export type CollaborationActivityRole = typeof COLLABORATION_ACTIVITY_ROLES[number];

export interface CollaborationActivityParticipant {
  feature: string;
  title: string;
  role: CollaborationActivityRole;
}

export const SCOPED_COLLABORATION_ACTIVITY_STAGES = [...COLLABORATION_ACTIVITY_STAGES, 'handoff'] as const;
export const SCOPED_COLLABORATION_ACTIVITY_ROLES = [...COLLABORATION_ACTIVITY_ROLES, 'human'] as const;

export interface ScopedCollaborationActivityParticipant extends Omit<CollaborationActivityParticipant, 'role'> {
  role: typeof SCOPED_COLLABORATION_ACTIVITY_ROLES[number];
}

export const COLLABORATION_ACTIVITY_HANDOFF_STATUSES = [
  'reserved', 'running', 'completed', 'failed', 'unconfirmed',
] as const;

export interface CollaborationActivityHandoff {
  id: string;
  status: typeof COLLABORATION_ACTIVITY_HANDOFF_STATUSES[number];
  operation?: { operationId: string; runId: string };
}

/** Public activity metadata. Each producer keeps its report and execution details. */
export interface CollaborationActivity {
  id: string;
  collaborationId: string;
  timestamp: string;
  sequence: number;
  stage: CollaborationActivityStage;
  source: CollaborationActivityParticipant;
  target: CollaborationActivityParticipant;
  receiptCount?: number;
}

export interface ScopedCollaborationActivityEvent extends Omit<CollaborationActivity, 'stage' | 'source' | 'target'> {
  stage: typeof SCOPED_COLLABORATION_ACTIVITY_STAGES[number];
  source: ScopedCollaborationActivityParticipant;
  target: ScopedCollaborationActivityParticipant;
  handoff?: CollaborationActivityHandoff;
}

export function isSessionActivity(value: ScopedCollaborationActivityEvent): value is CollaborationActivity {
  return value.stage !== 'handoff' && value.source.role !== 'human' && value.target.role !== 'human';
}
