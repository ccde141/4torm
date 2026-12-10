import type { LoadedAgent } from '../../../engine/shared/agent-loader.js';
import type { ContextMessage, NativeToolCall, ProviderReasoningEnvelope, ToolImageRef } from '../../../engine/shared/types.js';
import { frameworkError } from '../../../engine/shared/framework-error.js';
import type { ConversationImageRef } from '../infrastructure/attachments.js';
import type { MonsoonTurn, MonsoonTurnSpec } from '../runtime/turn-contract.js';
import type { MonsoonCollaborationMode } from '../../../shared/monsoon-collaboration.js';
import { MAX_MESSAGE_IMAGES } from '../../../shared/monsoon-attachments.js';
import type { MonsoonMessage, MonsoonSession } from '../domain/session.js';
import { storedMonsoonContext } from './active-context.js';
import { verifyLatestManualCompaction } from '../infrastructure/verified-compaction.js';

export interface MonsoonChatMessage {
  messageId?: string;
  role: string;
  content: string;
  origin?: ContextMessage['origin'];
  placement?: ContextMessage['placement'];
  humanInputId?: string;
  images?: ConversationImageRef[];
  modelHistoryState?: ContextMessage['modelHistoryState'];
  reasoningContent?: string;
  reasoningEnvelope?: ProviderReasoningEnvelope;
  toolCalls?: NativeToolCall[];
  toolCallId?: string;
  toolOk?: boolean;
  toolImages?: ToolImageRef[];
}

export interface MonsoonChatInput {
  sessionId: string;
  inputRunId?: string;
  agentId: string;
  model?: string;
  sourceMessageId?: string;
  requireAllImages?: boolean;
  messages: MonsoonChatMessage[];
}

export interface MonsoonContextRequest {
  dataDir: string;
  input: MonsoonChatInput;
  agent: LoadedAgent;
  spec: MonsoonTurnSpec;
  native: boolean;
  collaborationMode?: MonsoonCollaborationMode;
  storedMessages?: readonly MonsoonMessage[];
}

export interface MonsoonPreparedContext {
  systemPrompt: string;
  chatMessages: ContextMessage[];
}

export interface PreparedMonsoonChat extends MonsoonPreparedContext {
  sessionId: string;
  inputRunId?: string;
  agentId: string;
  agentName: string;
  effectiveModel: string;
  native: boolean;
  runner: MonsoonTurn;
}

export interface MonsoonChatRuntimePort {
  prepare(sessionId: string, options: MonsoonTurnSpec, runId: string): Promise<MonsoonTurn>;
  releasePreparation(sessionId: string, runner: MonsoonTurn, runId: string): void;
}

export interface MonsoonChatPorts {
  loadAgent(dataDir: string, agentId: string): Promise<LoadedAgent | null>;
  resolveNativeMode(dataDir: string, model: string): Promise<{ native: boolean }>;
  compileContext(request: MonsoonContextRequest): Promise<MonsoonPreparedContext>;
}

export class MonsoonChatPreparation {
  constructor(
    private readonly dataDir: string,
    private readonly runtime: MonsoonChatRuntimePort,
    private readonly ports: MonsoonChatPorts,
  ) {}

  async prepare(input: MonsoonChatInput & { inputRunId: string },
    readSession?: () => Promise<Partial<MonsoonSession> | null>,
  ): Promise<PreparedMonsoonChat> {
    const agent = await this.ports.loadAgent(this.dataDir, input.agentId);
    if (!agent) throw monsoonError(`Agent 不存在：${input.agentId}`);
    const effectiveModel = input.model || agent.model;
    const native = (await this.ports.resolveNativeMode(this.dataDir, effectiveModel)).native;
    const spec = turnSpec(this.dataDir, input.sessionId, agent, effectiveModel, native);
    spec.imageInput = currentImageInput(input);
    const runner = await this.runtime.prepare(input.sessionId, spec, input.inputRunId);
    try {
      const session = await readSession?.();
      const saved = hasSavedTurn(session, input) ? await verifyLatestManualCompaction(this.dataDir, session) : undefined;
      const contextInput = saved ? { ...input, messages: storedMonsoonContext(saved) } : input;
      if (saved) Object.assign(spec.imageInput, currentImageInput(contextInput));
      const context = await this.ports.compileContext({
        dataDir: this.dataDir, input: contextInput, agent, spec, native,
        ...(session?.collaborationMode ? { collaborationMode: session.collaborationMode } : {}),
        ...(session?.messages ? { storedMessages: session.messages } : {}),
      });
      return {
        ...context, runner, sessionId: input.sessionId, inputRunId: input.inputRunId,
        agentId: agent.id, agentName: agent.name, effectiveModel, native,
      };
    } catch (error) {
      this.runtime.releasePreparation(input.sessionId, runner, input.inputRunId);
      throw error;
    }
  }
}

/** The composer durably saves the current user turn and its assistant placeholder before calling chat. */
function hasSavedTurn(session: Partial<MonsoonSession> | null | undefined,
  input: MonsoonChatInput): session is MonsoonSession {
  return !!input.inputRunId && session?.id === input.sessionId && session.agentId === input.agentId
    && session.messages?.some(message => message.id === input.inputRunId
      && message.role === 'assistant' && message.runCommitted === false) === true;
}

function currentImageInput(input: MonsoonChatInput): NonNullable<MonsoonTurnSpec['imageInput']> {
  const current = [...input.messages].reverse().find(message => message?.role === 'user' && message.origin !== 'framework');
  const images = current?.images ?? [];
  if (!Array.isArray(images) || images.length > MAX_MESSAGE_IMAGES
    || images.some(image => !image || typeof image.id !== 'string')
    || new Set(images.map(image => image.id)).size !== images.length) {
    throw frameworkError({ code: 'MONSOON_IMAGE_INPUT_INVALID', kind: 'validation',
      message: `单条消息最多包含 ${MAX_MESSAGE_IMAGES} 张有效图片。`, source: 'monsoon.chat', retryable: false });
  }
  const sourceMessageId = typeof current?.messageId === 'string' && current.messageId.length <= 200
    && current.messageId ? current.messageId : input.sourceMessageId;
  if (current?.messageId && input.sourceMessageId && input.sourceMessageId !== current.messageId) {
    throw frameworkError({ code: 'MONSOON_IMAGE_SOURCE_MISMATCH', kind: 'validation',
      message: '本轮图片所属消息已变化，请重新添加。', source: 'monsoon.chat', retryable: false });
  }
  return { imageIds: images.map(image => image.id), limit: MAX_MESSAGE_IMAGES,
    requireAll: input.requireAllImages === true, ...(sourceMessageId ? { sourceMessageId } : {}) };
}

export function turnSpec(
  dataDir: string,
  sessionId: string,
  agent: LoadedAgent,
  model: string,
  native: boolean,
): MonsoonTurnSpec {
  return {
    dataDir, agentId: agent.id, model, temperature: agent.temperature,
    toolNames: agent.tools || [], toolMode: agent.toolMode, skillIds: agent.skills || [],
    workspace: agent.workspace, sandboxLevel: agent.sandboxLevel, sessionId, native, promptProfile: agent.promptProfile,
  };
}

function monsoonError(message: string) {
  return frameworkError({
    code: 'MONSOON_AGENT_NOT_FOUND', kind: 'not_found', message,
    source: 'monsoon.chat', retryable: false,
  });
}
