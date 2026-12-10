import type { FastifyInstance } from 'fastify';
import { isCollaborationFeatureId } from '../engine/collaboration/contracts.js';
import type { FeedbackEngine, FeedbackOperationScope } from '../engine/feedback/public.js';
import { frameworkError } from '../engine/shared/framework-error.js';
import { humanContext } from './collaboration-context.js';
import { streamFeedback } from './feedback-stream.js';

export async function feedbackRoutes(app: FastifyInstance, options: { feedback: FeedbackEngine }): Promise<void> {
  const streams = new Set<() => void>();
  let closing = false;
  const { feedback } = options;
  app.addHook('preClose', async () => {
    closing = true;
    for (const close of [...streams]) close();
  });
  app.post('/operation', async request =>
    feedback.openOperation(operationScope(request.body), humanContext(request)).snapshot());

  app.post('/activity', async request => {
    const scope = activityScope(request.body);
    const context = humanContext(request);
    return feedback.openActivity({ ...scope, actor: context.actor }, context).snapshot();
  });

  app.get('/operation/stream', async (request, reply) => {
    const scope = operationScope(request.query);
    const controller = new AbortController();
    const view = feedback.openOperation(scope, { ...humanContext(request), signal: controller.signal });
    if (closing) return reply.code(503).send();
    streamFeedback(reply, view, controller, streams);
  });

  app.get('/activity/stream', async (request, reply) => {
    const scope = activityScope(request.query);
    const controller = new AbortController();
    const context = { ...humanContext(request), signal: controller.signal };
    const view = feedback.openActivity({ ...scope, actor: context.actor }, context);
    if (closing) return reply.code(503).send();
    streamFeedback(reply, view, controller, streams);
  });
}

function operationScope(value: unknown): FeedbackOperationScope {
  const { feature, operationId, runId } = requestBody(value, ['feature', 'operationId', 'runId']);
  if (typeof operationId !== 'string' || typeof runId !== 'string') throw invalidBody();
  return { feature, operationId, runId };
}

function activityScope(value: unknown): { feature: string; scopeId: string } {
  const { feature, scopeId } = requestBody(value, ['feature', 'scopeId']);
  if (typeof scopeId !== 'string') throw invalidBody();
  return { feature, scopeId };
}

function requestBody(value: unknown, keys: readonly string[]): Record<string, unknown> & { feature: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !keys.includes(key))
    || !('feature' in value) || !isCollaborationFeatureId(value.feature)) throw invalidBody();
  return { ...value, feature: value.feature };
}

function invalidBody() {
  return frameworkError({
    code: 'FEEDBACK_QUERY_INVALID', kind: 'validation', retryable: false,
    message: '反馈查询参数无效', source: 'feedback.http',
  });
}
