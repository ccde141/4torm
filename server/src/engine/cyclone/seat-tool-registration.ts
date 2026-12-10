import type { ToolRegistrationEvent } from '../shared/tool-registration-response.js';
import { applyToolRegistrationAnswer } from '../shared/tool-registration-response.js';
import { formatTextToolResult } from '../shared/text-tool-protocol.js';
import type { CycloneInputIdentity, SeatData } from './types.js';
import { saveSeat } from './seat-store.js';

export async function applyPendingSeatResponse(
  dataDir: string,
  workshopId: string,
  seat: SeatData,
  answer: string,
  onEvent: (event: ToolRegistrationEvent) => void,
  identity?: CycloneInputIdentity,
): Promise<boolean> {
  const pending = seat.pending;
  if (!pending) throw new Error('工位未处于挂起状态');
  const delegated = identity?.delegatedAnswer;
  // Approving a tool registration may modify globally loaded tools, beyond the workshop grant.
  if (delegated && pending.toolRegistration) throw new Error('工具注册确认需要人类直接处理');
  const response = delegated ? describeDelegatedAnswer(delegated, answer) : answer;
  const origin = delegated ? 'framework' : 'human';
  if (pending.toolRegistration) {
    await applyToolRegistrationAnswer({
      dataDir,
      proposal: pending.toolRegistration,
      answer,
      messages: seat.messages,
      pendingToolCallId: pending.pendingToolCallId,
      onEvent,
    });
  } else if (pending.pendingToolCallId) {
    seat.messages.push({ role: 'tool', origin, toolCallId: pending.pendingToolCallId, content: response, ...identity });
  } else {
    seat.messages.push({ role: 'user', origin, content: formatTextToolResult('ask', response, true), ...identity });
  }
  seat.pending = undefined;
  await saveSeat(dataDir, workshopId, seat);
  return pending.native;
}

export function describeDelegatedAnswer(actor: NonNullable<CycloneInputIdentity['delegatedAnswer']>, answer: string): string {
  return '[委托代答：Agent ' + actor.agentId + '，请求 ' + actor.requestId + ']\n' + answer;
}
