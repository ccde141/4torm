import { createHmac, randomBytes } from 'node:crypto';
import type { ActiveHumanGate } from '../../../engine/tradewind/nodes/human-gate.js';
import { frameworkError } from '../../../engine/shared/framework-error.js';

const pageChars = 2400;
const keys = new WeakMap<ActiveHumanGate, Buffer>();

/** A cursor grants access to the next page only, for this reader and this arrival. */
export function readHumanGateReview(gate: ActiveHumanGate, reviewer: string, cursor?: string) {
  const totalChars = gate.envelopeContent.length;
  const offset = cursor === undefined ? 0 : Number(cursor.split('.', 1)[0]);
  if (cursor !== undefined && (!Number.isSafeInteger(offset) || offset <= 0 || offset >= totalChars
    || cursor !== proof(gate, reviewer, offset))) throw reviewRequired();
  const end = Math.min(totalChars, offset + pageChars);
  return { waiting: true as const, arrivedAt: gate.arrivedAt, offset, totalChars,
    envelopeContent: gate.envelopeContent.slice(offset, end),
    ...(end < totalChars ? { nextCursor: proof(gate, reviewer, end) } : { reviewRevision: proof(gate, reviewer, totalChars) }),
  };
}

export function assertHumanGateReviewed(gate: ActiveHumanGate, reviewer: string, revision?: string) {
  if (!revision || revision !== proof(gate, reviewer, gate.envelopeContent.length)) throw reviewRequired();
}

function proof(gate: ActiveHumanGate, reviewer: string, offset: number): string {
  let key = keys.get(gate);
  if (!key) {
    key = randomBytes(32);
    keys.set(gate, key);
  }
  const signature = createHmac('sha256', key).update(JSON.stringify([reviewer, offset])).digest('hex');
  return `${offset}.${signature}`;
}

function reviewRequired() {
  return frameworkError({ code: 'TRADEWIND_HUMAN_GATE_REVIEW_REQUIRED', kind: 'conflict', retryable: false,
    message: '请先读取当前待审信封的全部分页，再提交该执行与关卡的 reviewRevision',
    source: 'tradewind.control' });
}
