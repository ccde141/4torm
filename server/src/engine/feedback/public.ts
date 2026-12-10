import {
  CollaborationActivityFeed,
  type CollaborationActivityView,
  type ScopedCollaborationActivity,
} from '../collaboration/activity.js';
import type { ScopedCollaborationActivityEvent } from '../collaboration/activity-contract.js';
import {
  isCollaborationFeatureId,
  type CollaborationContext,
  type OperationIdentity,
} from '../collaboration/contracts.js';
import { assertEnabled, assertPermission } from '../collaboration/router-guards.js';
import { frameworkError } from '../shared/framework-error.js';
import type { ProbeItem } from '../../shared/probes/public.js';

export type { ScopedCollaborationActivity, ScopedCollaborationActivitySource } from '../collaboration/activity.js';
export type { ScopedCollaborationActivityEvent } from '../collaboration/activity-contract.js';

export interface FeedbackOperationScope extends OperationIdentity {
  feature: string;
}

export interface FeedbackOperationPort {
  inspectOperation(feature: string, identity: OperationIdentity, context: CollaborationContext): Promise<ProbeItem>;
  subscribeOperation(feature: string, identity: OperationIdentity, context: CollaborationContext,
    changed: () => void): (() => void) | undefined;
}

export interface FeedbackOperationView {
  snapshot(): Promise<ProbeItem & { feature: string }>;
  subscribe(changed: () => void): (() => void) | undefined;
}

const identifier = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/;

export class FeedbackEngine {
  readonly activity = new CollaborationActivityFeed();
  private operations?: FeedbackOperationPort;

  bindOperations(port: FeedbackOperationPort): void {
    if (this.operations) throw frameworkError({
      code: 'FEEDBACK_OPERATION_PORT_ALREADY_BOUND', kind: 'conflict', retryable: false,
      message: '反馈运行观察口已绑定', source: 'feedback',
    });
    this.operations = port;
  }

  openActivity(scope: ScopedCollaborationActivity, context: CollaborationContext): CollaborationActivityView<ScopedCollaborationActivityEvent> {
    return this.activity.openByScope(scope, context);
  }

  openOperation(input: FeedbackOperationScope, context: CollaborationContext): FeedbackOperationView {
    if (!input || !isCollaborationFeatureId(input.feature)
      || typeof input.operationId !== 'string' || !identifier.test(input.operationId)
      || typeof input.runId !== 'string' || !identifier.test(input.runId)) {
      throw frameworkError({
        code: 'FEEDBACK_OPERATION_INVALID', kind: 'validation', retryable: false,
        message: '反馈运行句柄无效', source: 'feedback',
      });
    }
    const { feature, operationId, runId } = input;
    const identity = { operationId, runId };
    const { signal } = context;
    assertEnabled(feature, context);
    assertPermission('observe', context, feature);
    signal?.throwIfAborted();

    const operations = this.operations;
    if (!operations) throw frameworkError({
      code: 'FEEDBACK_OPERATION_PORT_UNAVAILABLE', kind: 'internal', retryable: false,
      message: '反馈运行观察口尚未绑定', source: 'feedback',
    });
    return {
      async snapshot() {
        signal?.throwIfAborted();
        const fact = await operations.inspectOperation(feature, identity, context);
        signal?.throwIfAborted();
        return { ...fact, feature };
      },
      subscribe(changed) {
        signal?.throwIfAborted();
        let closed = false;
        const unsubscribe = operations.subscribeOperation(feature, identity, context, () => {
          if (!closed && !signal?.aborted) changed();
        });
        if (!unsubscribe) return;
        const close = () => {
          if (closed) return;
          closed = true;
          signal?.removeEventListener('abort', close);
          unsubscribe();
        };
        if (signal?.aborted) {
          close();
          signal.throwIfAborted();
        }
        signal?.addEventListener('abort', close, { once: true });
        return close;
      },
    };
  }
}
