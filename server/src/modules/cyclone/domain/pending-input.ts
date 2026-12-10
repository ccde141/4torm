import { createHash } from 'node:crypto';
import { frameworkError } from '../../../engine/shared/framework-error.js';
import type { SeatData } from '../../../engine/cyclone/types.js';

/** The same question text may be asked again in an unrelated turn. Match its saved context too. */
export function pendingInputFingerprint(state: { pending?: unknown; messages: readonly unknown[] } | null | undefined): string | undefined {
  if (!state?.pending) return;
  return createHash('sha256').update(JSON.stringify([state.pending, state.messages])).digest('hex');
}

export function requireCurrentAsk(state: Pick<SeatData, 'pending' | 'messages'>, expectedPendingRevision: string): void {
  if (state.pending?.toolRegistration) throw frameworkError({
    code: 'CYCLONE_ASK_REQUIRES_HUMAN', kind: 'permission', source: 'cyclone.pending-input', retryable: false,
    message: '工具注册确认需要人类直接处理，工作室委托不能代答',
  });
  if (pendingInputFingerprint(state) !== expectedPendingRevision) throw frameworkError({
    code: 'CYCLONE_ASK_CHANGED', kind: 'conflict', source: 'cyclone.pending-input', retryable: false,
    message: '挂起询问已变化，请重新读取目标会话',
  });
}
