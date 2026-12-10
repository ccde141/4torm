export const MONSOON_SESSION_TIERS = ['pinned', 'A', 'B', 'C', 'unassigned', 'archived'] as const;
export type MonsoonSessionTier = typeof MONSOON_SESSION_TIERS[number];

export function isMonsoonSessionTier(value: unknown): value is MonsoonSessionTier {
  return MONSOON_SESSION_TIERS.some(tier => tier === value);
}

export interface MonsoonSessionOrganization {
  id: string;
  agentId: string;
  tier: MonsoonSessionTier;
  organizationRevision: number;
  lastOpenedAt?: string;
  settingsUpdatedAt?: string;
}

interface SessionOrderKey {
  id: string;
  tier?: MonsoonSessionTier;
  settingsUpdatedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export function monsoonSessionActivityAt(session: Pick<SessionOrderKey, 'createdAt' | 'updatedAt' | 'settingsUpdatedAt'>): string {
  let latest = session.createdAt;
  for (const timestamp of [session.updatedAt, session.settingsUpdatedAt]) {
    if (timestamp && Date.parse(timestamp) > Date.parse(latest)) latest = timestamp;
  }
  return latest;
}

export function compareMonsoonSessionOrder(left: SessionOrderKey, right: SessionOrderKey): number {
  const leftTier = MONSOON_SESSION_TIERS.indexOf(left.tier ?? 'unassigned');
  const rightTier = MONSOON_SESSION_TIERS.indexOf(right.tier ?? 'unassigned');
  return leftTier - rightTier
    || Date.parse(monsoonSessionActivityAt(right)) - Date.parse(monsoonSessionActivityAt(left))
    || left.id.localeCompare(right.id);
}
