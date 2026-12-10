import type { ModuleTransportHandler, ModuleTransportManifest } from '../../../engine/collaboration/contracts.js';
import type { CollaborationActivityReader, CollaborationActivityScope } from '../../../engine/collaboration/activity.js';
import { frameworkError } from '../../../engine/shared/framework-error.js';

const identifier = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/;
type SessionIdentity = Pick<CollaborationActivityScope, 'agentId' | 'sessionId'>;

export const monsoonCollaborationActivityManifest: ModuleTransportManifest = {
  id: 'collaborationActivity', permission: 'observe', audiences: ['human'],
  inputSchema: { type: 'object', additionalProperties: false, required: ['agentId', 'sessionId'],
    properties: { agentId: { type: 'string', pattern: identifier.source }, sessionId: { type: 'string', pattern: identifier.source } } },
};

export function monsoonCollaborationActivityHandler(reader: CollaborationActivityReader,
  hasSession: (owner: SessionIdentity) => Promise<boolean>): ModuleTransportHandler {
  return {
    parse,
    async prepare(context, value) {
      const owner = value as SessionIdentity;
      if (!await hasSession(owner)) throw frameworkError({
        code: 'MONSOON_SESSION_NOT_FOUND', kind: 'not_found', message: '该季风会话不存在',
        source: 'monsoon.collaboration-activity', retryable: false,
      });
      return reader.open({ feature: 'monsoon', ...owner }, context);
    },
  };
}

function parse(value: unknown): SessionIdentity {
  const item = value as Partial<SessionIdentity> | null;
  if (!item || typeof item !== 'object' || Array.isArray(item)
    || typeof item.agentId !== 'string' || !identifier.test(item.agentId)
    || typeof item.sessionId !== 'string' || !identifier.test(item.sessionId)
    || Object.keys(item).some(key => key !== 'agentId' && key !== 'sessionId')) {
    throw frameworkError({ code: 'MONSOON_ACTIVITY_INPUT_INVALID', kind: 'validation',
      message: '协作动态会话参数无效', source: 'monsoon.collaboration-activity', retryable: false });
  }
  return { agentId: item.agentId, sessionId: item.sessionId };
}
