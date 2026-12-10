import { callPreparedModel } from '../shared/react/model-call.js';
/**
 * 气旋会长执行器 —— 每场会议（room）的场外私聊参谋
 *
 * 会长是纯文本参谋角色（对齐对流会议室的会长）：
 * - 零工具：不调用任何工具、不 ask、不 delegate，只输出文本建议
 * - 只读快照：System prompt 只携带本 room 的会议快照 + 在场工位名册（buildChairPrompt）
 * - 直连 LLM：不走 react-loop，单次 callLLM 流式产出
 * - 会话落 room.chairMessages（与 publicMessages 同文件、不同字段，对齐对流；按 room 隔离不串台）
 * - 与群聊发言共用 per-room 锁：同一 room 内会长与 speak 串行，避免并发覆盖 room 文件
 */

import type { CycloneInputIdentity } from './types.js';
import { callLLM } from '../shared/llm-bridge';
import { loadAgent } from '../shared/agent-loader';
import { buildChairPrompt } from './seat-prompt';
import type { SeatEvent } from './seat-runner';
import { loadWorkshop } from './workshop-store';
import { loadRoom, saveRoom, tryAcquireRoomLock } from './room-store';
import { withAgentActivity } from '../shared/agent-activity.js';
import { createChairCompactionCaller } from './chair-compaction-caller.js';
import type { LLMCaller } from '../shared/react/native-loop.js';
import { buildCycloneChairContext, finishCycloneChairContext } from './chair-context.js';
import { estimateCompactionTokens } from '../shared/compaction/index.js';
import { createAssistantContextMessage } from '../shared/provider-messages.js';
import type { ContextMessage } from '../shared/types.js';

/**
 * 人类给某场会议的会长发消息 → 会长纯文本响应（流式）。
 * 无工具、无挂起，单次 LLM 调用即出结论。落 room.chairMessages。
 */
export async function chatChair(
  dataDir: string,
  workshopId: string,
  roomId: string,
  humanMessage: string,
  onEvent: (ev: SeatEvent) => void,
  signal?: AbortSignal,
): Promise<{ content: string; rawContent: string }> {
  // 与群聊发言共用 per-room 锁：会长写 chairMessages、speak 写 publicMessages，同文件须串行
  const release = tryAcquireRoomLock(workshopId, roomId);
  if (!release) throw new Error('该群聊正在处理中，请稍后再试');
  try {
    return await chatChairWithinExecution(
      dataDir, workshopId, roomId, humanMessage, onEvent, signal,
    );
  } finally {
    release();
  }
}

/** 已由上层执行目录持有群聊锁时运行会长私聊。 */
export async function chatChairWithinExecution(
  dataDir: string,
  workshopId: string,
  roomId: string,
  humanMessage: string,
  onEvent: (ev: SeatEvent) => void,
  signal?: AbortSignal,
  inputIdentity?: CycloneInputIdentity,
): Promise<{ content: string; rawContent: string }> {
  const w = await loadWorkshop(dataDir, workshopId);
    if (!w) throw new Error('工作室不存在');
    if (!w.chairAgentId) throw new Error('该工作室未指定会长');
    const room = await loadRoom(dataDir, workshopId, roomId);
    if (!room) throw new Error('群聊不存在');
    const agent = await loadAgent(dataDir, w.chairAgentId);
    if (!agent) throw new Error(`会长绑定的 agent 不存在或已删除：${w.chairAgentId}`);

    if (!room.chairMessages) room.chairMessages = [];
    const { systemMessage } = await buildChairPrompt(dataDir, workshopId, room, w, agent);

    const previousPromptTokens = room.chairTokenUsage?.promptTokens;
    room.chairMessages.push({ role: 'user', content: humanMessage, timestamp: new Date().toISOString(),
      origin: inputIdentity?.dispatchId ? 'framework' : 'human', ...inputIdentity });
    room.chairCompactionNotice = undefined;
    room.chairCompaction = undefined;
    await saveRoom(dataDir, workshopId, room);
    onEvent({ type: 'input-accepted', timestamp: room.chairMessages.at(-1)?.timestamp });
    onEvent({ type: 'usage', usage: null });
    const messages = buildCycloneChairContext(room, systemMessage);
    const raw: LLMCaller = { call: (context, _options, onChunk, callSignal) => callLLM({
      dataDir, fullModelKey: agent.model, messages: context,
      options: { temperature: agent.temperature }, onChunk, signal: callSignal,
    }) };
    const llm = createChairCompactionCaller({ dataDir, workshopId, room, agent, messages, llm: raw,
      initialPromptTokens: previousPromptTokens, onNotice: onEvent, onProgress: onEvent });

    // 纯文本流式：累积 buffer，abort 时仍可保住已产出的内容
    let buf = '';
    const onChunk = (chunk: string) => { buf += chunk; onEvent({ type: 'token', content: chunk }); };

    let answer: ContextMessage;
    try {
      const r = await withAgentActivity(agent.id, 'cyclone', () => callPreparedModel(llm, messages, signal, { onChunk, onEvent: event => {
        if (event.type === 'model-request') onEvent(event);
      } }));
      answer = createAssistantContextMessage(r.content, undefined, r.reasoningContent,
        r.reasoningEnvelope, r.modelHistoryState);
      if (r.usage) room.chairTokenUsage = { ...r.usage };
      room.chairRequestEstimate = estimateCompactionTokens(messages);
    } catch (e) {
      // abort：保住已流式产出的片段；其他错误向上抛由路由 emit error
      if (signal?.aborted) answer = createAssistantContextMessage(buf);
      else throw e;
    }

    const { content } = answer;
    if (content) {
      room.chairMessages.push(answer);
      finishCycloneChairContext(room, messages, answer);
    }
    await saveRoom(dataDir, workshopId, room);
    onEvent({ type: 'usage', usage: room.chairTokenUsage ?? null });

    onEvent({ type: 'answer', content, rawContent: content });
    onEvent({ type: 'done' });
  return { content, rawContent: content };
}
