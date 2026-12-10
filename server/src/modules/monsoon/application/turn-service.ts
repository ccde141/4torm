import { FrameworkError, frameworkError } from '../../../engine/shared/framework-error.js';
import type { MonsoonEvent, MonsoonEventSink, MonsoonTurn, MonsoonTurnOutcome } from '../runtime/turn-contract.js';
import type { TokenUsage } from '../../../engine/shared/llm-bridge.js';
import type { ModelRequestUsage } from '../../../engine/shared/model-request-usage.js';
import type { MonsoonSession } from '../domain/session.js';
import type {
  MonsoonChatInput, MonsoonChatPreparation,
} from './chat-preparation.js';

interface TurnRuntimePort {
  trackPreparation<T>(work: () => Promise<T>): Promise<T>;
  get(sessionId: string): MonsoonTurn | undefined;
  getWaitingRunId(sessionId: string, runner: MonsoonTurn): string | undefined;
  claimResume(sessionId: string, runner: MonsoonTurn, runId: string): boolean;
  assertPrepared(sessionId: string, runner: MonsoonTurn, runId: string): void;
  releasePreparation(sessionId: string, runner: MonsoonTurn, runId: string): void;
  complete(sessionId: string, runner: MonsoonTurn, runId: string, status: MonsoonTurnOutcome,
    recordTerminal?: (status: MonsoonTurnOutcome) => Promise<void>): Promise<MonsoonTurnOutcome | undefined>;
  fail(sessionId: string, runner: MonsoonTurn, runId: string,
    failure?: { code?: string; message?: string }): void | Promise<void>;
}

type TurnSession = Pick<MonsoonSession, 'messageRevision'> & Partial<MonsoonSession>;

interface TurnSessionPort {
  get(agentId: string, sessionId: string): Promise<TurnSession | null>;
  updateTokenUsage(agentId: string, sessionId: string, usage: TokenUsage | null): Promise<unknown>;
  updateModelUsage?(agentId: string, sessionId: string, request: ModelRequestUsage): Promise<unknown>;
}

interface TurnJournalPort {
  begin(agentId: string, sessionId: string, runId: string, revision: number): Promise<{
    append(event: unknown): Promise<void>;
  }>;
}

export interface MonsoonTurnServicePorts {
  chat: Pick<MonsoonChatPreparation, 'prepare'>;
  runtime: TurnRuntimePort;
  sessions: TurnSessionPort;
  journal: TurnJournalPort;
  hasHistoricalRun(sessionId: string, runId: string): Promise<boolean>;
}

export interface MonsoonTurnExecution {
  sessionId: string;
  runId: string;
  agentId: string;
  runner: MonsoonTurn;
  record(event: MonsoonEvent): Promise<void>;
  execute(emit: MonsoonEventSink): Promise<unknown>;
  replyAcceptance?: Extract<MonsoonEvent, { type: 'reply-accepted' }>;
  description?: { agentName: string; model: string; native: boolean };
}

export class MonsoonTurnService {
  constructor(private readonly ports: MonsoonTurnServicePorts) {}

  start(input: MonsoonChatInput & { inputRunId: string }): Promise<MonsoonTurnExecution> {
    return this.ports.runtime.trackPreparation(() => this.prepareStart(input));
  }

  private async prepareStart(input: MonsoonChatInput & { inputRunId: string }): Promise<MonsoonTurnExecution> {
    let snapshot: Promise<TurnSession | null> | undefined;
    const readSession = () => snapshot ??= this.ports.sessions.get(input.agentId, input.sessionId);
    const prepared = await this.ports.chat.prepare(input, readSession);
    const execution = await this.begin(prepared.agentId, input.sessionId, input.inputRunId,
      prepared.runner, readSession);
    return {
      ...execution,
      description: {
        agentName: prepared.agentName, model: prepared.effectiveModel, native: prepared.native,
      },
      execute: emit => prepared.runner.chat(
        prepared.systemPrompt, prepared.chatMessages, emit, input.inputRunId,
      ),
    };
  }

  resume(
    sessionId: string, runId: string, answer: string, expectedWaitingRunId: string,
  ): Promise<MonsoonTurnExecution> {
    return this.ports.runtime.trackPreparation(() =>
      this.prepareResume(sessionId, runId, answer, expectedWaitingRunId));
  }

  private async prepareResume(
    sessionId: string, runId: string, answer: string, expectedWaitingRunId: string,
  ): Promise<MonsoonTurnExecution> {
    const runner = this.ports.runtime.get(sessionId);
    if (!runner) throw turnError('MONSOON_SESSION_NOT_ACTIVE', 'not_found', '会话不存在或已结束');
    if (!runner.isSuspended()) {
      throw turnError('MONSOON_SESSION_NOT_SUSPENDED', 'conflict', '会话未处于挂起状态');
    }
    if (!expectedWaitingRunId
      || this.ports.runtime.getWaitingRunId(sessionId, runner) !== expectedWaitingRunId) {
      throw turnError('MONSOON_RUN_MISMATCH', 'conflict', '目标提问已经被更新');
    }
    if (runId === expectedWaitingRunId) throw runIdConflict();
    if (!this.ports.runtime.claimResume(sessionId, runner, runId)) {
      throw turnError('MONSOON_SESSION_BUSY', 'conflict', '会话正在执行中');
    }
    const execution = await this.begin(runner.getAgentId(), sessionId, runId, runner);
    return { ...execution,
      replyAcceptance: { type: 'reply-accepted', waitingRunId: expectedWaitingRunId, answer },
      execute: emit => runner.resume(answer, emit, runId) };
  }

  private async begin(
    agentId: string,
    sessionId: string,
    runId: string,
    runner: MonsoonTurn,
    readSession = () => this.ports.sessions.get(agentId, sessionId),
  ): Promise<Omit<MonsoonTurnExecution, 'execute'>> {
    const { runtime } = this.ports;
    let recordTerminal: ((status: MonsoonTurnOutcome) => Promise<void>) | undefined;
    try {
      runtime.assertPrepared(sessionId, runner, runId);
      const session = await readSession();
      if (!session) throw new Error('会话不存在');
      if (hasPriorRun(session, runId) || await this.ports.hasHistoricalRun(sessionId, runId)) throw runIdConflict();
      runtime.assertPrepared(sessionId, runner, runId);
      const writer = await this.ports.journal.begin(
        agentId, sessionId, runId, session.messageRevision,
      );
      recordTerminal = status => writer.append({ type: 'done', status });
      runtime.assertPrepared(sessionId, runner, runId);
      return { agentId, sessionId, runId, runner, record: async event => {
        if (event.type === 'model-request') {
          await this.ports.sessions.updateModelUsage?.(agentId, sessionId, event.request);
        } else if (event.type === 'usage') {
          await this.ports.sessions.updateTokenUsage(agentId, sessionId, event.usage);
        }
        await writer.append(event);
      } };
    } catch (error) {
      await this.rejectPreparation(sessionId, runner, runId, error, recordTerminal);
      throw error;
    }
  }

  private async rejectPreparation(sessionId: string, runner: MonsoonTurn, runId: string,
    error: unknown, recordTerminal?: (status: MonsoonTurnOutcome) => Promise<void>): Promise<void> {
    const { runtime } = this.ports;
    const code = error instanceof FrameworkError ? error.data.code : 'MONSOON_JOURNAL_START_FAILED';
    if (['MONSOON_RUNTIME_CLOSING', 'MONSOON_RUN_ID_CONFLICT'].includes(code)) {
      runtime.releasePreparation(sessionId, runner, runId);
      return;
    }
    if (code === 'MONSOON_RUN_CANCELLED') {
      try { await runtime.complete(sessionId, runner, runId, 'aborted', recordTerminal); }
      catch (terminalError) {
        await runtime.fail(sessionId, runner, runId,
          { code: 'MONSOON_JOURNAL_WRITE_FAILED', message: (terminalError as Error).message });
        throw terminalError;
      }
      return;
    }
    await runtime.fail(sessionId, runner, runId, { code, message: (error as Error).message });
  }
}

function hasPriorRun(session: TurnSession, runId: string): boolean {
  return session.deletedMessageIds?.includes(runId) === true || session.messages?.some(message =>
    message.role === 'assistant' && (message.id === runId || message.inputRunId === runId)
    && (message.runCommitted !== false || message.id !== runId)) === true;
}

function runIdConflict() {
  return turnError('MONSOON_RUN_ID_CONFLICT', 'conflict', '执行标识已使用，请发起新一轮');
}

function turnError(
  code: string,
  kind: 'not_found' | 'conflict',
  message: string,
) {
  return frameworkError({ code, kind, message, source: 'monsoon.turn', retryable: false });
}
