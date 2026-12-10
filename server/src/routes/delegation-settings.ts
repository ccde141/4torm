import type { FastifyInstance, FastifyRequest } from 'fastify';
import { isCollaborationFeatureId } from '../engine/collaboration/contracts.js';
import { frameworkError } from '../engine/shared/framework-error.js';
import type { FeatureCoordinatorSettings } from '../services/feature-coordinator-settings.js';
import { humanContext } from './collaboration-context.js';

export async function delegationSettingsRoutes(app: FastifyInstance,
  { settings }: { settings: FeatureCoordinatorSettings }) {
  app.get('/delegation', request => {
    const context = requireAdmin(request);
    return Promise.all(settings.features().filter(feature => context.enabledFeatures.has(feature))
      .map(feature => settings.status(feature)));
  });
  app.put<{ Params: { feature: string } }>('/delegation/:feature', request => {
    const { feature } = request.params;
    const context = requireAdmin(request);
    if (!isCollaborationFeatureId(feature)) throw invalidSettings();
    if (!context.enabledFeatures.has(feature)) throw denied();
    const input = request.body as { modelKey?: unknown } | null;
    if (!input || Array.isArray(input) || Object.keys(input).length !== 1
      || !Object.hasOwn(input, 'modelKey')
      || (input.modelKey !== null && typeof input.modelKey !== 'string')) throw invalidSettings();
    return settings.bind(feature, input.modelKey);
  });
}

function requireAdmin(request: FastifyRequest) {
  const context = humanContext(request);
  if (!context.permissions.has('administer')) throw denied();
  return context;
}

function denied() {
  return frameworkError({ code: 'DELEGATION_SETTINGS_FORBIDDEN', kind: 'permission',
    message: '当前身份没有此功能区的统筹设置权限', source: 'delegation.settings', retryable: false });
}

function invalidSettings() {
  return frameworkError({ code: 'DELEGATION_SETTINGS_INPUT_INVALID', kind: 'validation',
    message: '统筹设置参数无效', source: 'delegation.settings', retryable: false });
}
