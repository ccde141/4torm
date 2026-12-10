import type { ContextMessage } from '../../shared/types.js';
import { callLLM } from '../../shared/llm-bridge.js';
import { loadAgent } from '../../shared/agent-loader.js';
import { callPreparedModel } from '../../shared/react/model-call.js';
import { activeNodeRunners } from '../nodes/agent.js';
import type { MeetingSessionData } from './meeting-session.js';
import type { MeetingStreamEvent } from './meeting-handlers.js';
import { buildOpeningPromptNoHistory, buildOpeningPromptWithHistory } from './meeting-prompts.js';
import { meetingOpeningCaller } from './meeting-context-compaction.js';
import { appendMeetingReasoning } from './meeting-reasoning.js';
import { recordMeetingRequest, recordMeetingUsage, TokenUsageRecordError } from './meeting-usage.js';
import { captureTokenUsage } from './token-usage.js';

export interface HandleMeetingOpenOpts {
  dataDir: string;
  session: MeetingSessionData;
  /** 上游信封内容（已拼接） */
  envelopeContent: string;
  signal?: AbortSignal;
  onEvent?: (ev: MeetingStreamEvent) => void;
}

/**
 * 入会摘要阶段。
 * 1. 信封内容 push 到 publicMessages（speaker = '[系统信息]'）
 * 2. 串行让每位 participant 调 LLM 生成入会发言
 *    - 有历史（NodeRunner 中存在非 system 消息）→ 总结进展
 *    - 无历史 → 自我介绍 + 初步立场
 * 3. 完成后 session.phase = 'discussion'
 */
export async function handleMeetingOpen(opts: HandleMeetingOpenOpts): Promise<void> {
  const { dataDir, session, envelopeContent, signal, onEvent } = opts;

  // 信封作为系统信息进入公共上下文
  session.publicMessages.push({
    speaker: '[系统信息]',
    content: envelopeContent || '（信封内容为空）',
    timestamp: Date.now(),
  });

  const participantLabels = session.participants.map(p => p.label);

  for (const participant of session.participants) {
    if (signal?.aborted) return;

    const label = participant.label;
    const agent = await loadAgent(dataDir, participant.agentId);
    if (!agent) {
      session.publicMessages.push({
        speaker: label,
        content: `（${label} 入会失败：Agent 实体不存在）`,
        timestamp: Date.now(),
      });
      continue;
    }

    // 读取该参与者 NodeRunner 当下的上下文快照（剔除 system）
    const runner = activeNodeRunners.get(participant.nodeId, session.executionId);
    const history = runner
      ? runner.getMessages().slice(1)
      : [];

    const systemText = history.length > 0
      ? buildOpeningPromptWithHistory(agent.name, agent.rolePrompt, label, session, participantLabels, [], agent.promptProfile)
      : buildOpeningPromptNoHistory(agent.name, agent.rolePrompt, label, session, participantLabels, agent.promptProfile);

    const messages: ContextMessage[] = [
      { role: 'system', content: systemText },
      ...history,
      { role: 'user', content: '请按上述要求给出你的入会发言。' },
    ];

    onEvent?.({ type: 'agent-start', label });

    // 先 push 占位消息，token 流式直接累加进这条消息（前端轮询可实时看到字符增长）
    const placeholderIdx = session.publicMessages.length;
    session.publicMessages.push({
      speaker: label,
      content: '',
      timestamp: Date.now(),
      streaming: true,
    });

    try {
      let streamRaw = '';
      const caller = await meetingOpeningCaller({ call: (context, _options, chunk, callSignal, _tools, reasoning) => callLLM({
        dataDir, fullModelKey: agent.model, messages: context, onChunk: chunk,
        signal: callSignal, onReasoning: reasoning,
      }) }, dataDir, session, agent.model, participant);
      const r = await captureTokenUsage(() => callPreparedModel(caller, messages, signal, {
        onChunk: (chunk) => {
          streamRaw += chunk;
          const slot = session.publicMessages[placeholderIdx];
          if (slot) slot.content = streamRaw;
          onEvent?.({ type: 'token', label, chunk });
        },
        onReasoning: (chunk) => {
          const slot = session.publicMessages[placeholderIdx];
          if (slot) appendMeetingReasoning(slot, chunk);
          onEvent?.({ type: 'reasoning', label, chunk });
        }, onEvent: event => { if (event.type === 'model-request') recordMeetingRequest(session, event, onEvent, label); },
        }), usage => recordMeetingUsage(session, usage, onEvent, label),
        event => recordMeetingRequest(session, event, onEvent, label));
      const answer = r.content.trim();
      const finalContent = answer || `（${label} 未给出有效入会发言）`;
      // 定稿：content 替换为 answer，rawContent 保留完整流，streaming=false
      const slot = session.publicMessages[placeholderIdx];
      if (slot) {
        slot.content = finalContent;
        slot.rawContent = r.content;
        slot.timestamp = Date.now();
        slot.streaming = false;
      }
      onEvent?.({ type: 'agent-done', label, content: finalContent, rawContent: r.content, reasoning: slot?.reasoning });
    } catch (e) {
      if (e instanceof TokenUsageRecordError) throw e;
      if ((e as Error).name === 'AbortError' && signal?.aborted) return;
      const reason = (e as Error).message;
      const errText = `（${label} 入会摘要生成失败：${reason}）`;
      const slot = session.publicMessages[placeholderIdx];
      if (slot) {
        slot.content = errText;
        slot.streaming = false;
      }
      onEvent?.({ type: 'agent-done', label, content: errText });
    }
  }

  session.phase = 'discussion';
}
