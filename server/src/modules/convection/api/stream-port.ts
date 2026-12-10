import type {
  ModuleTransportHandler, ModuleTransportManifest,
} from '../../../engine/collaboration/contracts.js';
import type { ConvectionRoundService, StartDiscussionRoundInput } from '../application/round-service.js';
import { parseDiscussionRoundInput, roundInputSchema } from './round-methods.js';

export function convectionStreamManifests(): ModuleTransportManifest[] {
  return [{ id: 'discussionRound', permission: 'execute', audiences: ['human', 'internal'],
    inputSchema: { ...roundInputSchema, required: ['sessionId', 'round'] } }];
}

export function convectionStreamHandlers(
  rounds: Pick<ConvectionRoundService, 'prepare'>,
): Record<string, ModuleTransportHandler> {
  return { discussionRound: {
    parse: parseDiscussionRoundInput,
    prepare: async (_context, input) => rounds.prepare(input as StartDiscussionRoundInput),
  } };
}
