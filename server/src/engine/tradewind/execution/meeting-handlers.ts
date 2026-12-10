/**
 * 信风 Meeting Handlers —— 工作流会议节点的发言与纪要处理
 *
 * 职责：
 * - handleSpeak：主持发言 → 参与 Agent 串行响应
 * - handleChair：人类给会长发消息 → 会长响应
 * - handleEnd：人类结束会议 → 会长生成纪要
 *
 * 运行特性：
 * - 纯内存态 MeetingSessionData（生命周期绑定当次工作流执行）
 * - 工具调用走信风的 execTool（HTTP /api/tools/exec）
 * - workspace 使用本工作流的共享工作区
 * - 会长纪要作为 meeting 节点的输出内容
 */

import type { ContextMessage } from '../../shared/types';
import { legacyToolArguments } from '../../shared/tool-arguments.js';
import type { ToolMediaAccess } from '../../shared/tool-media-access.js';
import type { MeetingSessionData, MeetingMessage, MeetingMessageActor } from './meeting-session';
import { callLLM, resolveNativeMode, type TokenUsage } from '../../shared/llm-bridge';
import { loadAgent } from '../../shared/agent-loader';
import { loadAgentToolDefs, type ToolDef } from '../../shared/tool-defs-loader';
import {
  runReActLoop,
  type LLMCaller,
  type ToolCaller,
} from './tradewind-react-adapter';
import { runTradewindReActNative } from './native-adapter';
import { emitMeetingUsage, recordMeetingUsage, recordMeetingRequest } from './meeting-usage.js';
import type { TokenUsageProgress } from './token-usage.js';
import { captureTokenUsage } from './token-usage.js';
import { callPreparedModel } from '../../shared/react/model-call.js';
import { meetingContextMessages, meetingSpeakerLabel } from './meeting-compaction-context.js';
import { meetingParticipantModelContext } from './meeting-participant-context.js';
import { meetingCompactionTransform } from './meeting-context-compaction.js';
import { buildChairContext, captureChairContextBoundary, chairCompactionCaller, finishChairContext } from './chair-context-compaction.js';
import { buildVirtualToolDefs } from './virtual-tools';
import { appendMeetingReasoning, createChairAssistantMessage } from './meeting-reasoning';
import { resolveTradewindTermination } from './tradewind-outcome.js';
import { FrameworkError } from '../../shared/framework-error.js';
import type { ReActTermination } from '../../shared/react/outcome.js';
import type { LLMCaller as SharedLLMCaller, ToolCallOutcome } from '../../shared/react/native-loop.js';
import type { FrameworkErrorKind } from '../../shared/framework-error.js';
import type { NodeRunner } from './node-runner.js';
import { tradewindExecutionOwner } from './background-tools.js';
import { buildMeetingAgentPrompt, buildMeetingChairSystem, buildMeetingMinutesSystem } from './meeting-prompts.js';

export { handleMeetingOpen, type HandleMeetingOpenOpts } from './meeting-opening.js';
export { buildMeetingAgentPrompt, buildMeetingChairSystem,
  buildOpeningPromptNoHistory, buildOpeningPromptWithHistory } from './meeting-prompts.js';

// ── 常量 ──────────────────────────────────────────────────────────

const HEARTBEAT_INTERVAL_MS = 5_000;

// ── 事件类型 ──────────────────────────────────────────────────────

export type MeetingStreamEvent =
  | (import('../../shared/model-request-usage.js').ModelRequestUsageEvent & { label?: string })
  | { type: 'agent-start'; label: string }
  | { type: 'token'; label: string; chunk: string }
  | { type: 'reasoning'; label: string; chunk: string }
  | { type: 'usage'; usage: TokenUsage | null; tokenUsage: TokenUsageProgress; label?: string }
  | { type: 'tool-call'; label: string; tool: string; args: Record<string, unknown> }
  | ({ type: 'tool-progress'; label: string } & import('../../shared/tool-progress.js').ToolPreparationProgress)
  | { type: 'tool-result'; label: string; tool: string; result: string; ok?: boolean; meta?: unknown;
      toolImages?: import('../../shared/types.js').ToolImageRef[] }
  | { type: 'heartbeat'; label: string; phase: string; elapsed: number }
  | { type: 'contact-start'; label: string; target: string }
  | { type: 'contact-done'; label: string; target: string; result: string; ok: boolean }
  | { type: 'agent-done'; label: string; content: string; rawContent?: string; reasoning?: string; toolCalls?: Array<{ tool: string; args: Record<string, unknown>; result: string; meta?: unknown }>; noReply?: boolean }
  | { type: 'chair-token'; chunk: string }
  | { type: 'chair-reasoning'; chunk: string }
  | { type: 'chair-done'; content: string; reasoningContent?: string }
  | { type: 'minutes-done'; content: string }
  | { type: 'error'; message: string; code?: string; kind?: FrameworkErrorKind };

// ── 辅助 ──────────────────────────────────────────────────────────

function formatPublicContext(session: MeetingSessionData): string {
  if (session.publicMessages.length === 0) return '（暂无发言）';
  return session.publicMessages
    .map(m => `[${meetingSpeakerLabel(m)}] ${typeof m.modelContent === 'string' ? m.modelContent : m.content}`)
    .join('\n\n');
}

async function execTool(
  tool: string,
  args: Record<string, unknown>,
  agentId: string,
  workspace: string,
  signal?: AbortSignal,
  onMeta?: (meta: unknown) => void,
  mediaAccess?: ToolMediaAccess,
  observation?: ReturnType<typeof tradewindExecutionOwner>,
): Promise<ToolCallOutcome> {
  const { execToolUnifiedOutcome } = await import('../../shared/exec-tool');
  return execToolUnifiedOutcome({ tool, args, agentId, workspaceDir: workspace, signal, onMeta, mediaAccess, observation,
    includeBackgroundControlHint: false });
}

/**
 * 会议室内 contact：联络 agent 节点。
 * 标头格式：[系统信息：来自会议室「xxx」- 协作者「yyy」的联络]
 */
export async function execMeetingContact(
  args: Record<string, string>,
  senderLabel: string,
  meetingLabel: string,
  signal?: AbortSignal,
  executionId?: string,
): Promise<ToolCallOutcome> {
  const { findRunnerByLabel, tryRegisterWait } = await import('./contact-registry');

  const target = args.target || '';
  const message = args.message || '';

  const found = findRunnerByLabel(target, executionId);
  if (!found) {
    return { result: `联络失败：找不到名为「${target}」的协作者。请检查可联络的节点名称。`, ok: false };
  }

  // 死锁检测（用会议室 nodeId 占位——这里无 nodeId，用 meetingLabel 做 key）
  const sourceKey = `meeting:${meetingLabel}:${senderLabel}`;
  const canWait = tryRegisterWait(sourceKey, found.nodeId, executionId);
  if (!canWait) {
    return { result: `联络被系统拒绝：「${target}」当前正在等待你的回复，反向联络会造成死锁。`, ok: false };
  }

  return completeMeetingContact(found.runner, target, message, senderLabel, meetingLabel, sourceKey, signal, executionId);
}

async function completeMeetingContact(
  runner: NodeRunner, target: string, message: string,
  senderLabel: string, meetingLabel: string, sourceKey: string, signal?: AbortSignal, executionId?: string,
): Promise<ToolCallOutcome> {
  const { clearWait } = await import('./contact-registry');
  try {
    const contactContent = `[系统信息：来自会议室「${meetingLabel}」- 协作者「${senderLabel}」的联络]\n\n${message}`;

    const answer = await new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error('contact 超时（20 分钟未响应）'));
      }, 20 * 60 * 1000);

      runner.push({
        source: 'contact',
        content: contactContent,
        recallInput: message,
        onComplete: (output) => {
          clearTimeout(timeout);
          resolve(output);
        },
        onFailure: (error) => {
          clearTimeout(timeout);
          reject(error);
        },
      });

      signal?.addEventListener('abort', () => {
        clearTimeout(timeout);
        reject(new Error('会议已中止'));
      }, { once: true });
    });

    return { result: `[来自「${target}」的回复]\n\n${answer}`, ok: true };
  } catch (e) {
    return { result: `联络「${target}」失败：${(e as Error).message}`, ok: false };
  } finally {
    clearWait(sourceKey, executionId);
  }
}

// ── handleSpeak ───────────────────────────────────────────────────

export interface HandleSpeakOpts {
  dataDir: string;
  workspace: string;
  session: MeetingSessionData;
  humanMessage: string;
  actor?: MeetingMessageActor;
  signal?: AbortSignal;
  onEvent?: (ev: MeetingStreamEvent) => void;
  /** 工作流团队名册（用于 contact 工具说明） */
  teamRoster?: Array<{ label: string; role: string }>;
}

export function shouldAttachMeetingToolCaller(
  toolDefs: ToolDef[], native: boolean, contactTargets: readonly string[],
): boolean {
  return native || toolDefs.length > 0 || contactTargets.length > 0;
}

/**
 * 人类或 Agent 发起公开发言，参与 Agent 串行响应。
 * 每个 Agent 跑信风的 react-loop（带工具能力）。
 * 返回最后一个 Agent 的 promptTokens（用于压缩阈值判断）。
 */
export async function handleSpeak(opts: HandleSpeakOpts): Promise<number | undefined> {
  const { dataDir, session, humanMessage, signal, onEvent: publish, teamRoster } = opts;
  const workspace = session.workspace ?? opts.workspace;
  const { workflowId, executionId, nodeId } = session;
  const target = workflowId && executionId ? { workflowId, executionId, nodeId, kind: 'meeting' as const } : undefined;
  const mediaAccess: ToolMediaAccess | undefined = target ? { dataDir, feature: 'tradewind', target } : undefined;
  const onEvent = (event: MeetingStreamEvent) => {
    const stream = session.streamingCurrent;
    if (stream && (event.type === 'tool-call' || event.type === 'contact-start')) {
      stream.toolCount = (stream.toolCount ?? 0) + 1;
      (stream.toolCalls ??= []).push({ tool: event.type === 'tool-call' ? event.tool : 'contact',
        args: event.type === 'tool-call' ? event.args : { target: event.target }, result: '' });
    }
    if (stream && (event.type === 'tool-result' || event.type === 'contact-done')) {
      const last = stream.toolCalls?.at(-1);
      if (last) { last.result = event.result;
        if (event.type === 'tool-result') { last.meta = event.meta; last.toolImages = event.toolImages; } }
    }
    publish?.(event);
  };

  const actor = opts.actor && opts.actor.type !== 'human' ? { type: opts.actor.type, id: opts.actor.id } : undefined;
  session.publicMessages.push({ speaker: actor?.id ?? '人类', ...(actor && { actor }), content: humanMessage, timestamp: Date.now() });
  session.round++;
  session.busy = true;
  let lastPromptTokens: number | undefined;
  let participantContext: Pick<ReturnType<typeof meetingParticipantModelContext>, 'project'> = { project: () => undefined };

  try {
    for (const participant of session.participants) {
      if (signal?.aborted) break;

      const agent = await loadAgent(dataDir, participant.agentId);
      if (!agent) continue;

      const label = participant.label;
      session.streamingCurrent = { speaker: label, content: '', reasoning: '' };
      participantContext = { project: () => undefined };
      onEvent?.({ type: 'agent-start', label });

      const observation = target ? tradewindExecutionOwner(target, participant.agentId) : undefined;
      const toolDefs = await loadAgentToolDefs(dataDir, agent.tools, agent.skills, agent.toolMode);

      // native 模式决议（按 agent.model 决定，每个参与者独立判断）
      const nativeDecision = await resolveNativeMode(dataDir, agent.model);

      // 构造 system prompt（参与者列表用 label）
      const participantLabels = session.participants.map(p => p.label);
      const contactTargetsForPrompt = session.participants
        .filter(p => p.label !== label)
        .map(p => ({ label: p.label, role: '会议参与者' }));
      const contactTargets = contactTargetsForPrompt.map(target => target.label);

      const systemText = buildMeetingAgentPrompt(
        agent,
        participantLabels,
        session,
        toolDefs,
        workspace,
        label,
        session.meetingLabel,
        dataDir,
        contactTargetsForPrompt,
        nativeDecision.native,
      );
      const messages: ContextMessage[] = [
        { role: 'system', content: systemText },
        ...meetingContextMessages(session.publicMessages),
      ];
      const compact = await meetingCompactionTransform(dataDir, session, agent.model);
      const llmTransform = (llm: SharedLLMCaller) => {
        const context = meetingParticipantModelContext(compact(llm), messages, () => session.publicMessages.length);
        participantContext = context;
        return context.llm;
      };

      // toolCaller：双路径共用，contact 路由不变
      //
      // tool-call/tool-result 事件来源：
      // - text 路径：由 shared text loop emit，handleSpeak 在 onEvent 里翻译
      // - native 路径：runReActLoopNative 内部不发 tool-* 事件，需 toolCaller 自己 emit
      //
      // 为避免 text 路径下重复事件，emitToolEvents 仅在 native 路径下为 true。
      const emitToolEvents = nativeDecision.native;
      const toolCaller: ToolCaller | undefined = shouldAttachMeetingToolCaller(
        toolDefs, nativeDecision.native, contactTargets,
      ) ? {
        async call(tool, rawArgs, onMeta) {
          // contact 假工具：联络 agent 节点（自带 contact-start/contact-done 事件，不发 tool-* 事件）
          if (tool === 'contact') {
            const args = legacyToolArguments(rawArgs);
            const target = args.target || '';
            onEvent?.({ type: 'contact-start', label, target });
            const outcome = await execMeetingContact(args, label, session.meetingLabel, signal, session.executionId);
              onEvent?.({ type: 'contact-done', label, target, result: outcome.result, ok: outcome.ok });
            return outcome;
          }
          if (emitToolEvents) onEvent?.({ type: 'tool-call', label, tool, args: rawArgs });
          try {
            let meta: unknown;
            const outcome = await execTool(tool, rawArgs, participant.agentId, workspace, signal, value => {
              meta = value;
              onMeta?.(value);
            }, mediaAccess, observation);
            if (emitToolEvents) onEvent?.({ type: 'tool-result', label, tool, ...outcome, meta });
            return outcome;
          } catch (e) {
            const err = `错误：${(e as Error).message}`;
            if (emitToolEvents) onEvent?.({ type: 'tool-result', label, tool, result: err, ok: false });
            return { result: err, ok: false };
          }
        },
      } : undefined;

      // 双路径分流执行
      let result: {
        content: string; rawContent: string;
        toolCalls: Array<{ tool: string; args: Record<string, unknown>; result: string; meta?: unknown }>;
        lastPromptTokens?: number; termination: ReActTermination;
      };

      if (nativeDecision.native) {
        // ── native 路径 ──
        // 虚拟工具 schema 注入（contact 必备；meeting 不允许 delegate）
        const virtualDefs = buildVirtualToolDefs({
          allowDelegate: false,
          contactTargets,
        });
        const allToolDefs = [...toolDefs, ...virtualDefs];

        const nativeResult = await runTradewindReActNative({
          dataDir,
          model: agent.model,
          temperature: agent.temperature ?? 0.7,
          messages,
          llmTransform,
          toolDefs: allToolDefs,
          toolCaller: toolCaller!,
          onUsageResolved: usage => recordMeetingUsage(session, usage),
          // 事件翻译：NodeRunnerEvent → MeetingStreamEvent（补 label）
          // 注意：tool-call/tool-result 由 toolCaller 内部 emit（contact-* 事件），
          // adapter 自身只 emit token / error，这里只翻译这两类
          onEvent: (ev) => {
            if (ev.type === 'token') {
              if (session.streamingCurrent) session.streamingCurrent.content += ev.content;
              onEvent?.({ type: 'token', label, chunk: ev.content });
            } else if (ev.type === 'reasoning') {
              if (session.streamingCurrent) appendMeetingReasoning(session.streamingCurrent, ev.content);
              onEvent?.({ type: 'reasoning', label, chunk: ev.content });
            } else if (ev.type === 'error') {
              onEvent?.({ type: 'error', message: ev.message });
            } else if (ev.type === 'usage') {
              emitMeetingUsage(session, ev.usage, onEvent, label);
            } else if (ev.type === 'model-request') {
              recordMeetingRequest(session, ev, onEvent, label);
            } else if (ev.type === 'tool-progress' || ev.type === 'heartbeat') {
              onEvent?.({ ...ev, label });
            }
          },
          signal,
        });

        result = {
          content: nativeResult.content,
          rawContent: nativeResult.rawContent,
          toolCalls: nativeResult.toolCalls,
          lastPromptTokens: nativeResult.lastPromptTokens,
          termination: nativeResult.termination,
        };
      } else {
        // ── text 路径（原有逻辑）──
        const llm: LLMCaller = {
          async call(msgs, _opts, onChunk, sig, onReasoning) {
            return captureTokenUsage(() => callLLM({
              dataDir,
              fullModelKey: agent.model,
              messages: msgs,
              options: { temperature: agent.temperature ?? 0.7 },
              onChunk,
              signal: sig,
              onReasoning,
            }), usage => recordMeetingUsage(session, usage));
          },
        };

        const textResult = await runReActLoop({
          messages,
          llm,
          llmTransform,
          tools: toolCaller,
          allowedTools: [
            ...toolDefs,
            ...buildVirtualToolDefs({
              allowDelegate: false,
              contactTargets,
            }),
          ].map(tool => tool.name),
          onEvent: (ev) => {
            if (ev.type === 'token') {
              if (session.streamingCurrent) session.streamingCurrent.content += ev.chunk;
              onEvent?.({ type: 'token', label, chunk: ev.chunk });
            }
            if (ev.type === 'reasoning') {
              if (session.streamingCurrent) appendMeetingReasoning(session.streamingCurrent, ev.chunk);
              onEvent?.({ type: 'reasoning', label, chunk: ev.chunk });
            }
            if (ev.type === 'usage') emitMeetingUsage(session, ev.usage, onEvent, label);
            if (ev.type === 'model-request') recordMeetingRequest(session, ev, onEvent, label);
            if (ev.type === 'heartbeat') onEvent?.({ type: 'heartbeat', label, phase: ev.phase, elapsed: ev.elapsed });
            if (ev.type === 'tool-call') onEvent?.({ type: 'tool-call', label, tool: ev.tool, args: ev.args });
            if (ev.type === 'tool-result') onEvent?.({ ...ev, label });
          },
          signal,
        });
        result = {
          content: textResult.content,
          rawContent: textResult.rawContent,
          toolCalls: textResult.toolCalls,
          lastPromptTokens: textResult.lastPromptTokens,
          termination: textResult.termination,
        };
      }

      // 记录最后一个 participant 的 promptTokens
      if (result.lastPromptTokens) lastPromptTokens = result.lastPromptTokens;

      // 外部中止由调用方确认；模型失败进入错误终态。
      const aborted = signal?.aborted;
      if (!aborted) resolveTradewindTermination(result.termination);
      const streamedContent = session.streamingCurrent?.content?.trim() || '';
      const reasoning = session.streamingCurrent?.reasoning || undefined;
      const compactions = session.streamingCurrent?.compactions;
      const modelContent = participantContext?.project(!!compactions?.length);
      const rawContent = compactions?.length ? session.streamingCurrent?.content : result.rawContent;
      const finalContent = (aborted ? streamedContent : result.content).trim();

      const hasContent = !!finalContent && !finalContent.startsWith('[中止]') && !finalContent.startsWith('[错误]');
      if (hasContent) {
        session.publicMessages.push({
          speaker: label,
          content: finalContent,
          timestamp: Date.now(),
          rawContent: rawContent || undefined,
          reasoning,
          ...(compactions?.length ? { compactions } : {}),
          ...(typeof modelContent === 'string' ? { modelContent } : {}),
          ...(aborted ? { executionStatus: 'stopped' as const } : {}),
          toolCalls: result.toolCalls.length > 0 ? result.toolCalls : undefined,
        });
      } else if (aborted && compactions?.length) {
        session.publicMessages.push({ speaker: label, content: '（执行已停止）', timestamp: Date.now(),
          executionStatus: 'stopped', rawContent: rawContent || undefined, reasoning,
          modelContent, compactions, toolCalls: result.toolCalls.length ? result.toolCalls : undefined });
      } else if (!aborted) {
        // 无有效回复：显式入库一条 noReply 消息（对齐信封轮的兜底做法）。
        // 让 round-done 权威快照带上它——既向用户呈现"未回复"，也让前端任何
        // 遗留的 streaming 占位气泡在快照替换时被自愈清除（不再永久转圈）。
        session.publicMessages.push({
          speaker: label,
          content: `（${label} 未回复）`,
          timestamp: Date.now(),
          noReply: true,
          ...(compactions?.length ? { compactions } : {}),
        });
      }
      session.streamingCurrent = undefined;
      participantContext = { project: () => undefined };
      onEvent?.({ type: 'agent-done', label, content: finalContent, rawContent: result.rawContent, reasoning, toolCalls: result.toolCalls, noReply: !hasContent && !aborted });

      if (aborted) break;
    }
  } finally {
    const stream = session.streamingCurrent;
    if (stream?.compactions?.length) session.publicMessages.push({ speaker: stream.speaker,
      content: stream.content || '（执行已停止）', rawContent: stream.content, reasoning: stream.reasoning,
      modelContent: participantContext?.project(true) ?? stream.modelContent,
      executionStatus: signal?.aborted ? 'stopped' : 'failed',
      toolCalls: stream.toolCalls, compactions: stream.compactions, timestamp: Date.now() });
    session.busy = false;
    session.streamingCurrent = undefined;
  }
  return lastPromptTokens;
}

// ── handleChair ───────────────────────────────────────────────────

export interface HandleChairOpts {
  dataDir: string;
  session: MeetingSessionData;
  humanMessage: string;
  signal?: AbortSignal;
  onEvent?: (ev: MeetingStreamEvent) => void;
}

/** 人类给会长发消息 → 会长响应（流式） */
export async function handleChair(opts: HandleChairOpts): Promise<void> {
  const { dataDir, session, humanMessage, signal, onEvent } = opts;

  session.chairMessages.push({ role: 'user', content: humanMessage });

  const agent = await loadAgent(dataDir, session.chairAgentId);
  if (!agent) {
    throw new FrameworkError({
      code: 'AGENT_NOT_FOUND', kind: 'not_found', message: '会长 Agent 不存在',
      source: 'tradewind.meeting.chair', retryable: false,
    });
  }

  const system = buildMeetingChairSystem(agent, session);

  const boundary = captureChairContextBoundary(session);
  const msgs = buildChairContext(system, session);

  const onChunk = onEvent
    ? (chunk: string) => { onEvent({ type: 'chair-token', chunk }); }
    : undefined;
  const onReasoning = onEvent
    ? (chunk: string) => { onEvent({ type: 'chair-reasoning', chunk }); }
    : undefined;
  const caller = chairCompactionCaller({ call: (messages, _options, chunk, callSignal, _tools, reasoning) => callLLM({
    dataDir, fullModelKey: agent.model, messages, onChunk: chunk, signal: callSignal, onReasoning: reasoning,
  }) }, dataDir, session, agent);

  try {
    const r = await captureTokenUsage(() => callPreparedModel(caller, msgs, signal, {
      onChunk: onChunk ? chunk => { onChunk(chunk); } : undefined,
      onReasoning: onReasoning ? chunk => { onReasoning(chunk); } : undefined,
      onEvent: event => { if (event.type === 'model-request') recordMeetingRequest(session, event, onEvent, 'chair'); },
    }),
    usage => recordMeetingUsage(session, usage, onEvent, 'chair'),
    event => recordMeetingRequest(session, event, onEvent, 'chair'));
    const answer = createChairAssistantMessage(r);
    session.chairMessages.push(answer);
    finishChairContext(session, msgs, answer, boundary);
    onEvent?.({ type: 'chair-done', content: r.content, reasoningContent: r.reasoningContent });
  } catch (e) {
    if (signal?.aborted) return;
    throw e;
  }
}

// ── handleEnd ─────────────────────────────────────────────────────
export interface HandleEndOpts {
  dataDir: string;
  session: MeetingSessionData;
  /** 团队名册（label + role），用于纪要中注入团队结构 */
  teamRoster?: Array<{ label: string; role: string }>;
  signal?: AbortSignal;
  onEvent?: (ev: MeetingStreamEvent) => void;
}

export interface MeetingEndResult {
  /** 会长生成的纪要全文 */
  minutes: string;
  /** 完整对话快照（已格式化为 [说话人] 内容） */
  transcript: string;
}

/** 人类结束会议 → 会长生成纪要 → 返回纪要 + 完整对话快照 */
export async function handleEnd(opts: HandleEndOpts): Promise<MeetingEndResult> {
  const { dataDir, session, teamRoster, signal, onEvent } = opts;

  const agent = await loadAgent(dataDir, session.chairAgentId);
  if (!agent) throw new Error('会长 Agent 不存在');

  const transcript = formatPublicContext(session);
  const system = buildMeetingMinutesSystem(agent, session, teamRoster);

  const msgs: ContextMessage[] = [system, ...meetingContextMessages(session.publicMessages),
    { role: 'user', content: '请按上述要求生成会议纪要。' }];
  const transform = await meetingCompactionTransform(dataDir, session, agent.model, false);
  const caller = transform({ call: (messages, _options, chunk, callSignal) => callLLM({
    dataDir, fullModelKey: agent.model, messages, onChunk: chunk, signal: callSignal,
  }) });

  const onChunk = onEvent
    ? (chunk: string) => { onEvent({ type: 'chair-token', chunk }); }
    : undefined;

  const r = await captureTokenUsage(
    () => callPreparedModel(caller, msgs, signal, { onChunk,
      onEvent: event => { if (event.type === 'model-request') recordMeetingRequest(session, event, onEvent, 'minutes'); } }),
    usage => recordMeetingUsage(session, usage, onEvent, 'minutes'),
    event => recordMeetingRequest(session, event, onEvent, 'minutes'),
  );
  signal?.throwIfAborted();
  if (!r.content.trim()) throw new Error('会长未生成会议纪要');
  onEvent?.({ type: 'minutes-done', content: r.content });
  return { minutes: r.content, transcript };
}
