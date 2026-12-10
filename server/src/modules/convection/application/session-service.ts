import { frameworkError } from '../../../engine/shared/framework-error.js';
import path from 'node:path';
import { rebuildPausedRunPlan, type ConvectionRunPlan } from '../domain/run-plan.js';
import type { ConvectionRoomActivity, ConvectionRoundSnapshot } from '../domain/session-snapshot.js';
import {
  createSession,
  deleteSession,
  listSessions,
  loadSession,
  saveSession,
  sessionWorkspace,
  tryAcquireSessionLock,
  type ConvectionSessionData,
  type ConvectionSessionSummary,
} from '../infrastructure/session-store.js';
import { prepareCompactionArchive } from '../../../engine/shared/compaction-archive.js';
import { summarizeConvectionSession, retainedConvectionMessages, type ConvectionSummary } from './manual-summary.js';
import { clearConvectionChairContext } from '../execution/chair-context.js';
import { runConvectionContextChange, type ConvectionCompactionSink } from './compaction-progress.js';
import type { CompactionProgress } from '../../../engine/shared/compaction/contracts.js';
import type { ModelRequestUsage } from '../../../engine/shared/model-request-usage.js';
import { withConvectionModelUsage } from '../execution/model-usage.js';
import { readConvectionCurrentInput, type ConvectionCurrentInput } from '../execution/current-input.js';
import { convectionDisplayMessages, convectionChairDisplayMessages, editConvectionDisplay, retainConvectionDisplay } from './display-history.js';

export interface CreateConvectionSessionInput {
  chairAgentId: string;
  participantAgentIds: string[];
  topic?: string;
  title?: string;
}

export interface ResetConvectionContextResult {
  ok: true;
  mode: 'clean' | 'summary';
  archived: string;
  summary?: string;
  summaryFailed: boolean;
}

type SummarizeSession = (session: ConvectionSessionData, signal?: AbortSignal) => Promise<string | ConvectionSummary>;

export class ConvectionSessionService {
  constructor(
    private readonly dataDir: string,
    private readonly summarize: SummarizeSession = (session, signal) =>
      summarizeConvectionSession(dataDir, session, signal),
    private readonly hasAgent?: (agentId: string) => Promise<boolean>,
    private readonly onChange?: (sessionId: string) => void,
    private readonly onCompaction?: ConvectionCompactionSink,
    private readonly onModelRequest?: (sessionId: string, scope: 'public' | 'chair', request: ModelRequestUsage) => void,
    private readonly onPlanChange?: (sessionId: string, plan: ConvectionRunPlan | null) => void,
    private readonly roomActivity?: (sessionId: string, plan?: ConvectionRunPlan) => ConvectionRoomActivity,
  ) {}

  async list(): Promise<Array<ConvectionSessionSummary & { activeRound: ConvectionRoundSnapshot | null }>> {
    const summaries = await listSessions(this.dataDir, session => readConvectionCurrentInput(this.dataDir, session));
    return summaries.map(summary => {
      const activity = this.roomActivity?.(summary.id, summary.runPlan);
      return { ...summary, activeRound: activity?.activeRound ?? null,
        runPlan: activity ? activity.runPlan ?? undefined : summary.runPlan };
    });
  }

  async read(sessionId: string): Promise<ConvectionSessionData & ConvectionCurrentInput> {
    const session = await this.require(sessionId);
    return { ...session, publicMessages: convectionDisplayMessages(session),
      chairMessages: convectionChairDisplayMessages(session),
      ...await readConvectionCurrentInput(this.dataDir, session) };
  }

  async require(sessionId: string): Promise<ConvectionSessionData> {
    const session = await loadSession(this.dataDir, identifier(sessionId));
    if (!session) throw sessionNotFound(sessionId);
    return session;
  }

  async create(input: CreateConvectionSessionInput): Promise<ConvectionSessionData> {
    const chairAgentId = identifier(input.chairAgentId);
    const participantAgentIds = identifiers(input.participantAgentIds, false);
    if (participantAgentIds.includes(chairAgentId)) invalidInput('主席不能同时作为参与者');
    for (const agentId of [chairAgentId, ...participantAgentIds]) await this.assertAgent(agentId);
    const title = optionalText(input.title);
    const topic = optionalText(input.topic);
    const session = await createSession(this.dataDir, {
      chairAgentId, participantAgentIds, ...(title ? { title } : {}), ...(topic ? { topic } : {}),
    });
    this.onChange?.(session.id);
    return session;
  }

  async save(session: ConvectionSessionData, signal?: AbortSignal): Promise<void> {
    await saveSession(this.dataDir, session, signal);
    this.onChange?.(session.id);
  }

  async rename(sessionId: string, title: string): Promise<void> {
    await this.withMutationLock(sessionId, async () => {
      const session = await this.require(sessionId);
      session.title = text(title);
      await this.save(session);
    });
  }

  async join(sessionId: string, agentId: string): Promise<string[]> {
    return this.withMutationLock(sessionId, async () => {
      const session = await this.require(sessionId);
      const member = identifier(agentId);
      if (member === session.chairAgentId) invalidInput('主席不能作为参与者');
      await this.assertAgent(member);
      if (!session.participantAgentIds.includes(member)) {
        await this.saveRoster(session, [...session.participantAgentIds, member]);
      }
      return [...session.participantAgentIds];
    });
  }

  async updateTopic(sessionId: string, topic: string): Promise<void> {
    await this.withMutationLock(sessionId, async () => {
      const session = await this.require(sessionId);
      session.topic = text(topic);
      await this.save(session);
    });
  }

  async leave(sessionId: string, agentId: string): Promise<string[]> {
    return this.withMutationLock(sessionId, async () => {
      const session = await this.require(sessionId);
      const member = identifier(agentId);
      const next = session.participantAgentIds.filter(id => id !== member);
      if (next.length !== session.participantAgentIds.length) {
        if (next.length === 0) throw frameworkError({
          code: 'CONVECTION_LAST_PARTICIPANT', kind: 'conflict',
          message: '会议至少需要一名与会 Agent；请先请入其他成员',
          source: 'convection.sessions', retryable: false,
        });
        await this.saveRoster(session, next);
      }
      return [...session.participantAgentIds];
    });
  }

  async reorder(sessionId: string, order: string[]): Promise<string[]> {
    return this.withMutationLock(sessionId, async () => {
      const session = await this.require(sessionId);
      const next = identifiers(order, true);
      if (next.length === 0) invalidInput('会议至少需要一名与会 Agent');
      if (!sameMembers(next, session.participantAgentIds)) invalidInput('参与者顺序必须包含当前全部成员');
      if (next.some((id, index) => id !== session.participantAgentIds[index])) await this.saveRoster(session, next);
      return [...next];
    });
  }

  private async saveRoster(session: ConvectionSessionData, members: string[]): Promise<void> {
    session.participantAgentIds = members;
    const plan = session.runPlan;
    if (plan?.state === 'paused') session.runPlan = rebuildPausedRunPlan(plan, members);
    await this.save(session);
    if (plan?.state === 'paused') this.onPlanChange?.(session.id, session.runPlan ?? null);
  }

  async setChair(sessionId: string, agentId: string): Promise<string> {
    return this.withMutationLock(sessionId, async () => {
      const session = await this.require(sessionId);
      const chair = identifier(agentId);
      await this.assertAgent(chair);
      if (session.participantAgentIds.includes(chair)) invalidInput('主席不能同时作为参与者');
      session.chairAgentId = chair;
      await this.save(session);
      return chair;
    });
  }

  async remove(sessionId: string): Promise<void> {
    await this.withMutationLock(sessionId, async () => {
      await this.require(sessionId);
      await deleteSession(this.dataDir, identifier(sessionId));
      this.onChange?.(sessionId);
    });
  }

  async withMutationLock<T>(sessionId: string, run: () => Promise<T>): Promise<T> {
    const release = tryAcquireSessionLock(identifier(sessionId));
    if (!release) throw frameworkError({ code: 'CONVECTION_SESSION_BUSY', kind: 'conflict',
      message: '对流会议正在执行，暂不能修改会话',
      source: 'convection.sessions', retryable: false });
    try { return await run(); } finally { release(); }
  }

  private async assertAgent(agentId: string): Promise<void> {
    if (this.hasAgent && !await this.hasAgent(agentId)) invalidInput('Agent 不存在');
  }

  async editMessage(sessionId: string, messageId: string, content: string): Promise<void> {
    await this.withMutationLock(sessionId, async () => {
      const session = await this.require(sessionId);
      if (typeof content !== 'string') invalidInput('消息内容必须是字符串');
      if (!editConvectionDisplay(session, identifier(messageId), content)) throw messageNotFound(messageId);
      clearConvectionChairContext(session);
      session.chairTokenUsage = undefined;
      await this.save(session);
    });
  }

  async deleteMessage(sessionId: string, messageId: string): Promise<void> {
    await this.withMutationLock(sessionId, async () => {
      const session = await this.require(sessionId);
      if (!editConvectionDisplay(session, identifier(messageId))) throw messageNotFound(messageId);
      clearConvectionChairContext(session);
      session.chairTokenUsage = undefined;
      await this.save(session);
    });
  }

  async changeChairContext(sessionId: string, mode: 'clean' | 'summary', signal?: AbortSignal) {
    return this.withMutationLock(sessionId, async () => {
      const { changeConvectionChairContext } = await import('./chair-context.js');
      const session = await this.require(sessionId);
      return this.withContextUsage(session, 'chair', () => runConvectionContextChange(session, 'chair', mode,
        next => this.save(next), (session, completed) => changeConvectionChairContext(
          this.dataDir, session, mode, (next, commitSignal) => this.save(next, commitSignal), signal, completed), signal, this.onCompaction));
    });
  }

  async resetContext(
    sessionId: string,
    mode: 'clean' | 'summary',
    signal?: AbortSignal,
  ): Promise<ResetConvectionContextResult> {
    return this.withMutationLock(sessionId, async () => {
      const session = await this.require(sessionId);
      return this.withContextUsage(session, 'public', () => runConvectionContextChange(
        session, 'public', mode, next => this.save(next),
        (session, completed) => this.resetLocked(session, mode, signal, completed), signal, this.onCompaction));
    });
  }

  private withContextUsage<T>(session: ConvectionSessionData, scope: 'public' | 'chair', run: () => Promise<T>): Promise<T> {
    return withConvectionModelUsage(this.dataDir, session, scope, event => {
      if (event.type === 'model-request') this.onModelRequest?.(session.id, scope, event.request);
    }, run);
  }

  private async resetLocked(session: ConvectionSessionData, mode: 'clean' | 'summary',
    signal?: AbortSignal, completed?: CompactionProgress):
    Promise<ResetConvectionContextResult> {
    const state = { ...(session.compactState ?? { disabled: false, archiveSeq: 0 }) };
    const archive = await prepareCompactionArchive(state, {
      archiveDir: path.join(sessionWorkspace(this.dataDir, session.id), 'bak'),
      fileName: sequence => `${String(sequence).padStart(3, '0')}.json`,
      payload: {
        publicMessages: session.publicMessages,
        chairMessages: session.chairMessages,
        chairActiveContext: session.chairActiveContext,
        publicDisplayHistory: session.publicDisplayHistory,
        publicDisplayContextCount: session.publicDisplayContextCount,
        publicExecutionDraft: session.publicExecutionDraft,
        chairDisplayHistory: session.chairDisplayHistory,
        chairDisplayContextCount: session.chairDisplayContextCount,
      },
    });
    if (!archive.ok) throw archiveFailed(archive.error);
    // Archive may already exist when summarization fails. Persist its sequence while
    // retaining both active histories so another attempt cannot overwrite the archive.
    session.compactState = state;
    await this.save(session);
    const result = mode === 'summary' ? await this.summarize(session, signal) : undefined;
    const summary = (typeof result === 'string' ? result : result?.summary)?.trim();
    const retained = typeof result === 'string' ? retainedConvectionMessages(session.publicMessages)
      : result?.retained ?? [];
    if (mode === 'summary' && !summary) throw new Error('会议压缩摘要为空，已保留原会话');
    signal?.throwIfAborted();
    if (completed) completed.updatedAt = Date.now();
    const next: ConvectionSessionData = { ...session, compactionProgress: completed };
    next.publicMessages = summary ? [{
      speaker: '系统', content: `[会话归档摘要]\n\n${summary}`, publicContent: summary,
      timestamp: Date.now(), compactionId: completed?.id,
    }, ...retained] : [];
    if (summary) retainConvectionDisplay(session, next, next.publicMessages[0]);
    else { next.publicDisplayHistory = undefined; next.publicDisplayContextCount = undefined; }
    next.publicExecutionDraft = undefined;
    if (mode === 'clean') next.runPlan = undefined;
    clearConvectionChairContext(next);
    next.tokenUsage = undefined;
    next.publicLatestTokenUsage = undefined;
    next.publicUsageIncomplete = undefined;
    next.chairTokenUsage = undefined;
    next.compactState = state;
    await this.save(next, signal);
    Object.assign(session, next);
    if (mode === 'clean') this.onPlanChange?.(session.id, null);
    return {
      ok: true, mode, archived: `${String(archive.sequence).padStart(3, '0')}.json`,
      ...(summary ? { summary } : {}),
      summaryFailed: false,
    };
  }
}

function identifiers(value: unknown, allowEmpty: boolean): string[] {
  if (!Array.isArray(value) || (!allowEmpty && value.length === 0)) {
    throw invalidInput('参与者列表无效');
  }
  const result = value.map(identifier);
  if (new Set(result).size !== result.length) throw invalidInput('参与者不能重复');
  return result;
}

function identifier(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/.test(value)) {
    throw invalidInput('标识无效');
  }
  return value;
}

function text(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 500) throw invalidInput('文本无效');
  return value.trim();
}

function optionalText(value: unknown): string | undefined {
  return value === undefined ? undefined : text(value);
}

function sameMembers(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every(id => right.includes(id));
}

function invalidInput(message: string): never {
  throw frameworkError({ code: 'CONVECTION_SESSION_INPUT_INVALID', kind: 'validation', message,
    source: 'convection.sessions', retryable: false });
}

function sessionNotFound(sessionId: string) {
  return frameworkError({ code: 'CONVECTION_SESSION_NOT_FOUND', kind: 'not_found',
    message: '对流会话不存在', source: 'convection.sessions', retryable: false,
    details: { sessionId } });
}

function messageNotFound(messageId: string) {
  return frameworkError({ code: 'CONVECTION_MESSAGE_NOT_FOUND', kind: 'not_found',
    message: '对流消息不存在', source: 'convection.sessions', retryable: false,
    details: { messageId } });
}

function archiveFailed(cause: Error) {
  return frameworkError({ code: 'CONVECTION_ARCHIVE_FAILED', kind: 'io',
    message: '对流会话归档失败，重置已中止', source: 'convection.sessions', retryable: false,
  }, { cause });
}
