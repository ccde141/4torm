import type { ChatMessage, ToolStep } from '../../types';
import type { TokenUsage } from '../../store/chat-token';
import type { TaskBoard } from '../../utils/taskboard';
import { applyDelegateStreamEvent, finalizeStreamAnswer, isDelegateStreamEvent } from './delegate-stream-events';
import { applyInputEvent, type InputEvent } from './input-events';
import type { MonsoonBrowserEvent } from './sse-events';
import { appendToolStep, finishLatestToolStep } from './tool-step-events';
import { appendCompactionActivity, clearCompactionNotices, compactionCheckpoint } from './compaction-events';
import { appendActivityText, appendActivityTool, appendTeamActivity, parseTeamActivity } from './activity-sequence';
import { clearStreamProgress, retainStopped } from './stream-retention';

export interface ProjectionEffect {
  flush?: 'immediate' | 'throttled';
  firstOutput?: boolean;
  taskboard?: TaskBoard | null;
  usage?: TokenUsage | null;
  revision?: number;
}

type Phase = NonNullable<ChatMessage['streamingPhase']>;

function phaseTiming(message: ChatMessage, phase: Phase, sampleMs?: number, restart = false) {
  const continuing = !restart && message.streamingPhase === phase;
  if (continuing && message.phaseStartedAt !== undefined && sampleMs === undefined) {
    return { streamingPhase: phase, phaseStartedAt: message.phaseStartedAt, phaseElapsed: message.phaseElapsed };
  }
  const milliseconds = typeof sampleMs === 'number' && Number.isFinite(sampleMs) ? Math.max(0, sampleMs) : 0;
  const observedStart = Date.now() - milliseconds;
  const phaseElapsed = Math.round(milliseconds / 1000);
  return { streamingPhase: phase,
    phaseStartedAt: continuing ? Math.min(message.phaseStartedAt ?? observedStart, observedStart) : observedStart,
    phaseElapsed: continuing ? Math.max(message.phaseElapsed ?? 0, phaseElapsed) : phaseElapsed };
}

export class MonsoonMessageProjection {
  private current: ChatMessage[];
  private streamContent = '';
  private readonly assistantId: string;
  private readonly agentId: string;
  private readonly generateMessageId: () => string;
  private readonly journalStartedAt?: string;

  constructor(
    messages: ChatMessage[],
    assistantId: string,
    agentId: string,
    generateMessageId: () => string,
    journalStartedAt?: string,
  ) {
    this.current = messages;
    this.assistantId = assistantId;
    this.agentId = agentId;
    this.generateMessageId = generateMessageId;
    this.journalStartedAt = journalStartedAt;
  }

  get messages(): ChatMessage[] { return this.current; }
  get content(): string { return this.streamContent; }

  acceptHumanInput(): void { this.current = clearCompactionNotices(this.current); }

  apply(event: MonsoonBrowserEvent): ProjectionEffect {
    if (event.type.startsWith('input-')) {
      if (event.type === 'input-received') this.acceptHumanInput();
      this.current = applyInputEvent(this.current, this.assistantId, event as InputEvent);
      return { flush: 'immediate' };
    }
    if (event.type === 'token' || event.type === 'reasoning') return this.output(event);
    if (event.type === 'tool-progress') {
      const message = this.find();
      if (message) {
        const tool = typeof event.tool === 'string' ? event.tool : undefined;
        this.replace({ ...message,
          ...phaseTiming(message, 'tool-preparing', Number(event.elapsed ?? 0),
            Boolean(tool && message.streamingTool && tool !== message.streamingTool)),
          streamingTool: tool, streamingArgumentChars: Number(event.argumentChars ?? 0), streamingStatus: undefined });
      }
      return { flush: 'throttled', firstOutput: true };
    }
    if (event.type === 'team-activity') {
      const activity = parseTeamActivity(event);
      const message = this.find();
      if (activity && message) this.replace(appendTeamActivity(message, activity));
      return { flush: 'immediate' };
    }
    if (event.type === 'tool-call' || event.type === 'tool-result') return this.tool(event);
    const startsDelegate = event.type === 'delegate-start';
    const endsDelegate = event.type === 'delegate-done';
    if (isDelegateStreamEvent(event)) {
      const toolIndex = this.find()?.toolSteps?.length ?? 0;
      this.current = applyDelegateStreamEvent(this.current, this.assistantId, event);
      const message = this.find();
      if (startsDelegate) {
        if (message) this.replace(appendActivityTool(message, toolIndex));
      } else if (endsDelegate && message?.streamingTool === 'delegate') {
        this.replace({ ...message, ...phaseTiming(message, 'llm-waiting', undefined, true), streamingTool: undefined });
      }
      return { flush: 'throttled' };
    }
    return this.lifecycle(event);
  }

  private output(event: MonsoonBrowserEvent): ProjectionEffect {
    const message = this.find();
    if (!message) return {};
    const content = requiredText(event.content, event.type);
    if (event.type === 'token') this.streamContent += content;
    const next: ChatMessage = {
      ...message,
      ...(event.type === 'token'
        ? { content: this.streamContent }
        : { reasoningContent: `${message.reasoningContent ?? ''}${content}` }),
      ...phaseTiming(message, event.type === 'token' ? 'model-output' : 'reasoning'),
      streamingStatus: undefined, streamingTool: undefined, streamingArgumentChars: undefined,
    };
    this.replace(event.type === 'token' ? appendActivityText(next, content) : next);
    return { flush: 'throttled', firstOutput: true };
  }


  private tool(event: MonsoonBrowserEvent): ProjectionEffect {
    const message = this.find();
    if (!message) return {};
    if (event.type === 'tool-call') {
      this.current = appendToolStep(this.current, this.assistantId,
        requiredText(event.tool, 'tool'), isRecord(event.args) ? event.args : {});
      const next = this.find();
      if (next) this.replace(appendActivityTool(next, (next.toolSteps?.length ?? 1) - 1));
      this.patch({ ...phaseTiming(message, 'tool-exec', undefined, true),
        streamingTool: event.tool, streamingArgumentChars: undefined });
      return { flush: 'immediate' };
    }
    const meta = isRecord(event.meta) ? event.meta : {};
    if (message.toolSteps) {
      this.current = finishLatestToolStep(this.current, this.assistantId,
        requiredText(event.result, 'result'), event.ok !== false, {
          before: typeof meta.before === 'string' ? meta.before : undefined,
          pendingAutomation: meta.pendingAutomation as ToolStep['pendingAutomation'],
          workflowExecution: meta.workflowExecution as ToolStep['workflowExecution'],
          toolImages: event.toolImages as ToolStep['toolImages'],
        });
      this.patch({ ...phaseTiming(message, 'llm-waiting', undefined, true),
        streamingStatus: undefined, streamingTool: undefined, streamingArgumentChars: undefined });
    }
    return { flush: 'immediate',
      ...('taskboard' in meta ? { taskboard: meta.taskboard as TaskBoard | null } : {}) };
  }

  private lifecycle(event: MonsoonBrowserEvent): ProjectionEffect {
    if (event.type === 'image-omission') {
      const { included, omitted, sourceMessageId } = event;
      if (typeof included !== 'number' || !Number.isSafeInteger(included) || included < 0
        || typeof omitted !== 'number' || !Number.isSafeInteger(omitted) || omitted <= 0) return {};
      this.patch({ imageOmission: { included, omitted,
        ...(typeof sourceMessageId === 'string' && sourceMessageId ? { sourceMessageId } : {}) } });
      return { flush: 'immediate' };
    }
    if (event.type === 'error' && event.code === 'MODEL_REQUIRED_IMAGES_NOT_SENT') {
      const message = this.find();
      if (message?.imageOmission?.included !== 0) return {};
      this.replace({ ...clearStreamProgress(message), contextOmitted: true });
      return { flush: 'immediate' };
    }
    if (event.type === 'done') {
      const message = this.find();
      if (event.status === 'aborted') this.current = retainStopped(this.current, this.assistantId);
      else if (message) this.replace(clearStreamProgress(message));
      return { flush: 'immediate' };
    }
    if (event.type === 'compaction-notice') {
      this.patch({ compactionNotice: requiredText(event.message, 'message') });
      return { flush: 'immediate' };
    }
    if (event.type === 'context-compacted') {
      const { marker, revision } = compactionCheckpoint(event);
      const current = [...this.current];
      const existing = current.some(message => message.id === marker.id);
      if (!existing) {
        const index = current.findIndex(message => message.id === this.assistantId);
        current.splice(index < 0 ? current.length : index, 0, marker);
      }
      this.current = current.map(message => message.id === this.assistantId ? appendCompactionActivity(message, marker) : message);
      return { flush: 'immediate', revision, ...(!existing ? { usage: null } : {}) };
    }
    if (event.type === 'answer') {
      this.current = finalizeStreamAnswer(this.current, this.assistantId,
        event as Parameters<typeof finalizeStreamAnswer>[2], this.agentId);
      return { flush: 'immediate' };
    }
    if (event.type === 'ask') return this.ask(event);
    if (event.type === 'notice') {
      const message = this.find();
      if (message) this.replace({ ...message,
        ...(typeof event.message === 'string' && event.message.includes('排队') ? phaseTiming(message, 'queued') : {}),
        streamingStatus: typeof event.message === 'string' ? event.message : undefined });
      return { flush: 'immediate' };
    }
    if (event.type === 'heartbeat') {
      const message = this.find();
      if (!message) return {};
      const phase = event.phase === 'team-waiting' ? 'team-waiting'
        : event.phase === 'delegation-waiting' ? 'delegation-waiting'
        : event.phase === 'memory-recalling' ? 'memory-recalling'
        : event.phase === 'tool-exec' ? 'tool-exec' : 'llm-waiting';
      const recalling = phase === 'memory-recalling' || message.streamingPhase === 'memory-recalling';
      this.replace({ ...message, ...phaseTiming(message, phase, Number(event.elapsed ?? 0)),
        ...(recalling || phase !== message.streamingPhase
          ? { streamingStatus: undefined, streamingTool: undefined, streamingArgumentChars: undefined } : {}),
        ...(event.phase === 'team-waiting' ? { streamingTool: Array.isArray(event.members)
          ? event.members.filter((value): value is string => typeof value === 'string').join('、') : undefined,
          streamingStatus: undefined } : {}),
        ...(event.phase === 'delegation-waiting' ? { streamingTool: undefined, streamingArgumentChars: undefined } : {}) });
      return recalling ? { flush: 'immediate', firstOutput: true } : { flush: 'throttled' };
    }
    if (event.type === 'usage') return { usage: event.usage === null ? null : usage(event.usage) };
    return {};
  }

  private ask(event: MonsoonBrowserEvent): ProjectionEffect {
    const question = requiredText(event.question, 'question');
    const clean = this.streamContent.trim();
    if (clean) this.patch({ content: clean });
    const ask: ChatMessage = {
      id: this.generateMessageId(), role: 'assistant', content: question,
      timestamp: this.journalStartedAt ?? new Date().toISOString(), agentId: this.agentId,
      ask: { question, options: Array.isArray(event.options)
        ? event.options.filter((item): item is string => typeof item === 'string') : undefined,
        answered: false, sourceRunId: this.assistantId },
    };
    this.current = [...this.current, ask];
    return { flush: 'immediate' };
  }

  private find(): ChatMessage | undefined {
    return this.current.find(message => message.id === this.assistantId);
  }

  private replace(next: ChatMessage): void {
    this.current = this.current.map(message => message.id === this.assistantId ? next : message);
  }

  private patch(patch: Partial<ChatMessage>): void {
    const message = this.find();
    if (message) this.replace({ ...message, ...patch });
  }
}

function usage(value: unknown): TokenUsage | undefined {
  if (!isRecord(value)) return undefined;
  const promptTokens = Number(value.promptTokens);
  const completionTokens = Number(value.completionTokens);
  const totalTokens = Number(value.totalTokens ?? promptTokens + completionTokens);
  if (![promptTokens, completionTokens, totalTokens].every(Number.isFinite)) return undefined;
  return { promptTokens, completionTokens, totalTokens };
}

function requiredText(value: unknown, field: string): string {
  if (typeof value !== 'string') throw new Error(`季风事件缺少 ${field}`);
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
