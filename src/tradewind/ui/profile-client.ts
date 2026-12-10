import { invokeFeature } from '../../api/collaboration';

export interface AutoProfile {
  id: string;
  name: string;
  cadence: { kind: 'relative'; gapSec: number };
  overlap: 'skip' | 'queue';
  lapBound: number | null;
  carryOver: 'accumulate' | 'reset' | 'summary';
  loopNote?: string;
  summaryPrompt?: string;
}

export interface ProfileCatalog {
  workflowId: string;
  profiles: AutoProfile[];
  revision: string;
}

export async function listProfiles(workflowId: string, fallback = '加载循环档案失败', signal?: AbortSignal): Promise<ProfileCatalog> {
  return invokeFeature('tradewind', 'readWorkflowProfileCatalog', { workflowId }, fallback, { signal });
}

export async function saveProfiles(workflowId: string, profiles: AutoProfile[], expectedRevision: string,
  fallback = '保存循环档案失败'): Promise<{ revision: string }> {
  return invokeFeature('tradewind', 'saveWorkflowProfiles', { workflowId, profiles, expectedRevision }, fallback);
}

export async function deleteProfile(workflowId: string, profileId: string, expectedRevision: string,
  fallback = '删除循环档案失败'): Promise<{ revision: string }> {
  return invokeFeature('tradewind', 'deleteWorkflowProfile', { workflowId, profileId, expectedRevision }, fallback);
}
