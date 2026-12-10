import {
  COLLABORATION_ACTIVITY_HANDOFF_STATUSES, isSessionActivity,
  SCOPED_COLLABORATION_ACTIVITY_ROLES, SCOPED_COLLABORATION_ACTIVITY_STAGES,
  type CollaborationActivity, type CollaborationActivityHandoff, type ScopedCollaborationActivityEvent,
  type ScopedCollaborationActivityParticipant,
} from './activity-contract.js';
import { isCollaborationFeatureId, type CollaborationContext } from './contracts.js';
import { assertEnabled, assertPermission, routerError } from './router-guards.js';

export interface CollaborationActivityScope {
  readonly feature: string;
  readonly agentId: string;
  readonly sessionId: string;
}

export interface ScopedCollaborationActivity {
  readonly feature: string;
  readonly actor: Readonly<Pick<CollaborationContext['actor'], 'type' | 'id'>>;
  readonly scopeId: string;
}

export interface ScopedCollaborationActivitySource {
  listByScope(scope: ScopedCollaborationActivity): Promise<readonly ScopedCollaborationActivityEvent[]>;
  subscribeByScope(scope: ScopedCollaborationActivity, changed: () => void): () => void;
}

export interface CollaborationActivitySource extends Partial<ScopedCollaborationActivitySource> {
  list(scope: CollaborationActivityScope): Promise<readonly CollaborationActivity[]>;
  /** Invalidate after a committed activity change for this exact scope. */
  subscribe(scope: CollaborationActivityScope, changed: () => void): () => void;
}

export interface CollaborationActivityView<Event extends ScopedCollaborationActivityEvent = CollaborationActivity> {
  snapshot(): Promise<{ events: Event[] }>;
  subscribe(changed: () => void): () => void;
}

export interface CollaborationActivityReader {
  open(scope: CollaborationActivityScope, context: CollaborationContext): CollaborationActivityView;
}

type ActivitySourceView = {
  snapshot(): Promise<readonly ScopedCollaborationActivityEvent[]>;
  subscribe(changed: () => void): () => void;
};

const activityLimit = 200;
const identifier = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/;

export class CollaborationActivityFeed implements CollaborationActivityReader {
  private readonly sources = new Map<string, Partial<CollaborationActivitySource>>();

  registerSource(id: string, source: CollaborationActivitySource | ScopedCollaborationActivitySource): void {
    const registration: Partial<CollaborationActivitySource> = source;
    const legacy = typeof registration?.list === 'function' && typeof registration.subscribe === 'function';
    const scoped = typeof registration?.listByScope === 'function' && typeof registration.subscribeByScope === 'function';
    if (typeof id !== 'string' || !identifier.test(id)
      || (!legacy && !scoped)
      || (registration.listByScope !== undefined || registration.subscribeByScope !== undefined) && !scoped) {
      throw routerError('COLLABORATION_ACTIVITY_SOURCE_INVALID', 'validation', '协作动态来源无效');
    }
    if (this.sources.has(id)) {
      throw routerError('COLLABORATION_ACTIVITY_SOURCE_DUPLICATE', 'conflict', '协作动态来源重复注册');
    }
    this.sources.set(id, registration);
  }

  open(input: CollaborationActivityScope, context: CollaborationContext): CollaborationActivityView {
    const scope = activityScope(input);
    const sources = [...this.sources.values()].flatMap(source => {
      const { list, subscribe } = source;
      if (!list || !subscribe) return [];
      return [{
        snapshot: () => list.call(source, scope),
        subscribe: (changed: () => void) => subscribe.call(source, scope, changed),
      }];
    });
    return activityView(scope.feature, context, sources, (value, allowed) => {
      const event = normalizeActivity(value, allowed);
      return event && isSessionActivity(event) ? event : undefined;
    });
  }

  openByScope(input: ScopedCollaborationActivity, context: CollaborationContext): CollaborationActivityView<ScopedCollaborationActivityEvent> {
    const scope = scopedActivity(input, context);
    const sources = [...this.sources.values()].flatMap(source => {
      const { listByScope, subscribeByScope } = source;
      if (!listByScope || !subscribeByScope) return [];
      return [{
        snapshot: () => listByScope.call(source, scope),
        subscribe: (changed: () => void) => subscribeByScope.call(source, scope, changed),
      }];
    });
    return activityView(scope.feature, context, sources, normalizeActivity);
  }
}

function activityView<Event extends ScopedCollaborationActivityEvent>(feature: string, context: CollaborationContext,
  sources: readonly ActivitySourceView[], normalize: (value: unknown, allowed: ReadonlySet<string>) => Event | undefined,
): CollaborationActivityView<Event> {
  assertEnabled(feature, context);
  assertPermission('observe', context, feature);
  const { signal } = context;
  signal?.throwIfAborted();
  const allowed = new Set(context.enabledFeatures);
  return {
    async snapshot() {
      signal?.throwIfAborted();
      const items = await Promise.all(sources.map(source => source.snapshot()));
      signal?.throwIfAborted();
      const events = new Map<string, Event>();
      for (const batch of items) {
        for (const value of batch) {
          const event = normalize(value, allowed);
          if (!event) continue;
          const previous = events.get(event.id);
          if (!previous || compareVersion(event, previous) > 0) events.set(event.id, event);
        }
      }
      return { events: [...events.values()].sort(compareActivity).slice(-activityLimit) };
    },
    subscribe(changed) {
      signal?.throwIfAborted();
      const stops: (() => void)[] = [];
      let closed = false;
      const notify = () => {
        if (!closed && !signal?.aborted) changed();
      };
      const close = () => {
        if (closed) return;
        closed = true;
        signal?.removeEventListener('abort', close);
        for (const stop of stops.splice(0)) stop();
      };
      try {
        for (const source of sources) {
          signal?.throwIfAborted();
          stops.push(source.subscribe(notify));
        }
        signal?.throwIfAborted();
        signal?.addEventListener('abort', close, { once: true });
      } catch (error) {
        close();
        throw error;
      }
      return close;
    },
  };
}

function activityScope(input: CollaborationActivityScope): CollaborationActivityScope {
  if (!input || !isCollaborationFeatureId(input.feature) || !isIdentifier(input.agentId) || !isIdentifier(input.sessionId)) {
    throw routerError('COLLABORATION_ACTIVITY_SCOPE_INVALID', 'validation', '协作动态范围无效');
  }
  return Object.freeze({ feature: input.feature, agentId: input.agentId, sessionId: input.sessionId });
}

function scopedActivity(input: ScopedCollaborationActivity, context: CollaborationContext): ScopedCollaborationActivity {
  if (!input || !isCollaborationFeatureId(input.feature) || !isIdentifier(input.scopeId)
    || !input.actor || !isIdentifier(input.actor.id)
    || (input.actor.type !== 'human' && input.actor.type !== 'agent' && input.actor.type !== 'system')) {
    throw routerError('COLLABORATION_ACTIVITY_SCOPE_INVALID', 'validation', '协作动态范围无效');
  }
  if (input.actor.id !== context.actor.id || input.actor.type !== context.actor.type) {
    throw routerError('COLLABORATION_ACTIVITY_SCOPE_FORBIDDEN', 'permission', '无法读取其他身份的协作动态', input.feature);
  }
  return Object.freeze({ feature: input.feature, scopeId: input.scopeId,
    actor: Object.freeze({ type: input.actor.type, id: input.actor.id }) });
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && identifier.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isNonnegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function normalizeParticipant(value: unknown, allowed: ReadonlySet<string>): ScopedCollaborationActivityParticipant | undefined {
  if (!isRecord(value) || !isCollaborationFeatureId(value.feature) || !allowed.has(value.feature)
    || typeof value.title !== 'string' || !value.title.trim()) return;
  const role = SCOPED_COLLABORATION_ACTIVITY_ROLES.find(role => role === value.role);
  if (!role) return;
  return { feature: value.feature, title: value.title.trim().slice(0, 100), role };
}

function normalizeHandoff(value: unknown): CollaborationActivityHandoff | undefined {
  if (!isRecord(value) || !isIdentifier(value.id)) return;
  const status = COLLABORATION_ACTIVITY_HANDOFF_STATUSES.find(status => status === value.status);
  if (!status) return;
  if (value.operation === undefined) {
    if (status === 'running' || status === 'completed') return;
    return { id: value.id, status };
  }
  if (status === 'reserved' || !isRecord(value.operation)
    || !isIdentifier(value.operation.operationId) || !isIdentifier(value.operation.runId)) return;
  return { id: value.id, status, operation: { operationId: value.operation.operationId, runId: value.operation.runId } };
}

function normalizeActivity(value: unknown, allowed: ReadonlySet<string>): ScopedCollaborationActivityEvent | undefined {
  if (!isRecord(value) || !isIdentifier(value.id) || !isIdentifier(value.collaborationId)
    || typeof value.timestamp !== 'string' || !isNonnegativeInteger(value.sequence)) return;
  const timestamp = Date.parse(value.timestamp);
  const stage = SCOPED_COLLABORATION_ACTIVITY_STAGES.find(stage => stage === value.stage);
  const source = normalizeParticipant(value.source, allowed);
  const target = normalizeParticipant(value.target, allowed);
  if (!Number.isFinite(timestamp) || !stage || !source || !target) return;
  const handoff = stage === 'handoff' ? normalizeHandoff(value.handoff) : undefined;
  if (stage === 'handoff' && !handoff) return;
  return {
    id: value.id, collaborationId: value.collaborationId, timestamp: new Date(timestamp).toISOString(),
    sequence: value.sequence, stage, source, target,
    ...(isNonnegativeInteger(value.receiptCount) ? { receiptCount: value.receiptCount } : {}),
    ...(handoff ? { handoff } : {}),
  };
}

function compareVersion(left: ScopedCollaborationActivityEvent, right: ScopedCollaborationActivityEvent): number {
  return left.sequence - right.sequence || left.timestamp.localeCompare(right.timestamp)
    || JSON.stringify(left).localeCompare(JSON.stringify(right));
}

function compareActivity(left: ScopedCollaborationActivityEvent, right: ScopedCollaborationActivityEvent): number {
  return left.timestamp.localeCompare(right.timestamp) || left.collaborationId.localeCompare(right.collaborationId)
    || left.sequence - right.sequence || left.id.localeCompare(right.id);
}
