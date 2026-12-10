import type { CollaborationContext } from '../../../engine/collaboration/contracts.js';

export type RunObservationContext = Pick<CollaborationContext, 'actor' | 'audience'>;

export function canObserveMonsoonRun(context: RunObservationContext | undefined, agentId: string | undefined): boolean {
  return context?.audience !== 'agent'
    || (context.actor.type === 'agent' && context.actor.id === agentId);
}

export function projectMonsoonRunFact<T extends { errorMessage?: string }>(
  context: RunObservationContext | undefined, fact: T,
): Omit<T, 'errorMessage'> {
  if (context?.audience !== 'agent') return fact;
  const { errorMessage: _privateDiagnostic, ...visible } = fact;
  return visible;
}
