import { randomUUID } from 'node:crypto';
import type { ExecutionCapabilityOwner } from '../../../services/execution-capability-registry.js';
import { closeExecutionCapabilityScope } from '../../../services/execution-capability-scope.js';
import { callLLM } from '../../shared/llm-bridge.js';
import type { LoadedAgent } from '../../shared/agent-loader.js';
import type { ToolDef } from '../../shared/tool-defs-loader.js';
import type { SandboxLevel } from '../../shared/sandbox-prompt.js';
import type { ContextMessage } from '../../shared/types.js';
import { subAgentCompaction } from '../../shared/sub-agent-compaction.js';
import { buildTextToolProtocol } from '../../shared/prompt.js';
import { runReActLoop } from '../../shared/react/text-loop.js';
import { runReActLoopNative, SuspendSignal, type NativeReActLoopParams } from '../../shared/react/native-loop.js';
import type { SubAgentEvent, SubAgentResult } from './sub-agent-runner.js';

interface ExecutionParams {
  agent: LoadedAgent;
  model: string;
  tools: ToolDef[];
  systemPrompt: string;
  task: string;
  context: string;
  dataDir: string;
  workspaceDir?: string;
  sandboxSection: string;
  escalationNote: string;
  constraintsSection: string;
  maxRounds: number;
  signal: AbortSignal;
  emitEvent: (event: SubAgentEvent) => void;
  parentSandboxLevel: SandboxLevel;
}

const DONE_REMINDER = '请调用 done 工具提交你的结果；普通回复不代表子任务已交付。summary 中保留完整结果。';

/** 信风拥有子任务收口规则；公共循环仅负责模型与工具协议。 */
export async function runTradewindSubAgentExecution(params: ExecutionParams, native: boolean): Promise<SubAgentResult> {
  const owner: ExecutionCapabilityOwner = { scope: 'conversation', ownerId: `tradewind-subagent:${randomUUID()}` };
  let summary: string | undefined;
  let protocolError: string | undefined;
  let rounds = 0;
  let reminded = false;
  const protocol = native
    ? '使用提供的工具完成任务。任务完成时必须调用 done，summary 填写完整结果；调用后立即结束。'
    : buildTextToolProtocol(params.tools);
  const messages: ContextMessage[] = [
    { role: 'system', content: [params.systemPrompt, protocol, params.sandboxSection,
      params.escalationNote, params.constraintsSection].join('\n\n') },
    { role: 'user', content: `任务：${params.task}\n\n背景：${params.context}` },
  ];
  const llm = subAgentCompaction({ call: (context, _options, onChunk, signal, tools, onReasoning, onToolProgress) => callLLM({
    dataDir: params.dataDir, fullModelKey: params.model, messages: context,
    options: { temperature: params.agent.temperature }, onChunk, signal,
    tools: native ? tools : undefined, onReasoning, onToolProgress,
  }) }, { ...params, compactionArea: 'tradewindConversation' });
  const finish = (result: SubAgentResult): SubAgentResult => {
    params.emitEvent({ type: result.status === 'error' ? 'error' : 'done', data: result });
    return result;
  };
  try {
    const loop: NativeReActLoopParams = {
      messages, llm, maxTurns: params.maxRounds, signal: params.signal,
      toolDefs: params.tools, allowedTools: params.tools.map(tool => tool.name),
      completion: native ? { tool: 'done', reminder: { text: DONE_REMINDER, maxReminders: 1 } } : undefined,
      onToolError: cause => cause instanceof SuspendSignal
        ? { reason: 'tradewind-subagent-done', question: cause.question } : undefined,
      beforeFinish: async () => {
        if (reminded) return [];
        reminded = true;
        return [DONE_REMINDER];
      },
      tools: { call: async (tool, args) => {
        if (tool === 'done') {
          if (typeof args.summary !== 'string' || !args.summary.trim()) {
            protocolError = 'done requires a non-empty summary.';
          } else summary = args.summary;
          // 两种协议均在 done 处退出，不能再执行同批或下一轮工具。
          throw new SuspendSignal('tradewind-subagent-done');
        }
        if (tool === 'delegate') return { result: 'SubAgent cannot call delegate recursively.', ok: false };
        rounds++;
        params.emitEvent({ type: 'tool_call', data: { tool, args } });
        const { executeToolOutcome } = await import('../../../services/tool-executor.js');
        try {
          const outcome = await executeToolOutcome(params.dataDir, tool, args, params.agent.id,
            params.workspaceDir, params.parentSandboxLevel, undefined, params.signal, undefined, owner);
          params.emitEvent({ type: 'tool_result', data: { tool, result: outcome.result, ok: outcome.ok,
            ...(outcome.toolImages?.length ? { toolImages: outcome.toolImages } : {}) } });
          return outcome;
        } catch (cause) {
          const result = cause instanceof Error ? cause.message : String(cause);
          params.emitEvent({ type: 'tool_result', data: { tool, result, ok: false } });
          return { result, ok: false };
        }
      } },
      onEvent: event => {
        if (event.type === 'token' || event.type === 'reasoning') {
          params.emitEvent({ type: event.type, data: { t: event.chunk ?? '' } });
        }
      },
    };
    const result = await (native ? runReActLoopNative(loop) : runReActLoop(loop));
    if (params.signal.aborted) return finish({ status: 'aborted', summary: 'SubAgent 被外部中止', rounds });
    if (protocolError) return finish({ status: 'error', summary: 'SubAgent 协议错误', error: protocolError, rounds });
    if (summary !== undefined) return finish({ status: 'success', summary, rounds });
    const termination = result.termination;
    if ((termination.status === 'anomaly' || termination.status === 'failed') && termination.error.code === 'REACT_TURN_LIMIT') {
      return finish({ status: 'timeout', summary: 'SubAgent 未能在规定轮次内完成', rounds: result.turns });
    }
    const error = termination.status === 'failed' || termination.status === 'anomaly'
      ? termination.error.message : 'SubAgent must call done instead of returning natural language.';
    return finish({ status: 'error', summary: result.content || 'SubAgent 未完成交付', error, rounds });
  } catch (cause) {
    return finish(params.signal.aborted
      ? { status: 'aborted', summary: 'SubAgent 被外部中止', rounds }
      : { status: 'error', summary: 'SubAgent 执行失败', rounds,
        error: cause instanceof Error ? cause.message : String(cause) });
  } finally {
    await closeExecutionCapabilityScope(owner);
  }
}
