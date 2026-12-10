import type { ConvectionSessionData } from '../infrastructure/session-store.js';
import type { LoadedAgent } from '../../../engine/shared/agent-loader.js';
import { buildConvectionChairContext } from './chair-context.js';
import { buildConvectionChairPrompt } from './prompt-profiles.js';

/** Shared by the real assistant request and its read-only input projection. */
export function buildConvectionChairMessages(
  session: ConvectionSessionData, chair: Pick<LoadedAgent, 'name' | 'rolePrompt' | 'promptProfile'>,
) {
  return buildConvectionChairContext(session, { role: 'system',
    content: buildConvectionChairPrompt({ chairName: chair.name, rolePrompt: chair.rolePrompt,
      topic: session.topic, promptProfile: chair.promptProfile }) });
}
