import type { CollaborationActivity } from '../engine/collaboration/activity-contract.js';
import type { DelegationRecord } from '../engine/delegation/types.js';

/** A historical copy shown in the conversation, never registered with the delegation engine. */
export type InheritedDelegation = Pick<DelegationRecord, 'id' | 'feature' | 'objective' | 'status'
  | 'createdAt' | 'updatedAt' | 'revision' | 'commands' | 'events' | 'reports' | 'toolResults' | 'handoffs' | 'acceptance'> & {
  activity: CollaborationActivity[];
};
export type MonsoonBranchDelegationReader = (owner: {
  agentId: string; sessionId: string;
}) => Promise<readonly InheritedDelegation[]>;
