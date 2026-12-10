import { loadAgent } from '../../../engine/shared/agent-loader.js';
import { createHash } from 'node:crypto';
import { frameworkError } from '../../../engine/shared/framework-error.js';
import type { ConvectionSessionService } from './session-service.js';
import type { ResolvedOutputBudget } from '../../../engine/collaboration/contracts.js';
import type { ConvectionSessionData } from '../infrastructure/session-store.js';
import type { ConvectionRoundKind } from '../domain/session-snapshot.js';
import { publicConvectionSpeech } from '../execution/compaction-context.js';
import type { ConvectionRunRepository } from '../infrastructure/run-repository.js';
import { readDiscussionRounds, type DiscussionScope, type DiscussionRound } from './discussion-round-reader.js';
import { convectionDisplayMessages, convectionChairDisplayMessages } from './display-history.js';

export interface LiveDiscussionView {
  session: ConvectionSessionData;
  round: ConvectionRoundKind;
  runId: string;
  speaker: string;
  draft: string;
  message?: string;
  speakingAgentId?: string;
  startedStep?: number;
}

export interface CreateDiscussionInput {
  title: string;
  topic: string;
  chairAgentId: string;
  participantAgentIds: string[];
}

export interface CreateDiscussionResult extends CreateDiscussionInput {
  sessionId: string;
}

export interface DiscussionView {
  sessionId: string;
  title: string;
  topic: string;
  chairAgentId: string;
  participantAgentIds: string[];
  messages: Array<{ speaker: string; content: string; timestamp?: number; complete?: boolean }>;
  truncated: boolean;
  empty?: boolean;
  activeRound?: { round: ConvectionRoundKind; runId: string };
  notice?: string;
}

export class ConvectionDiscussionService {
  constructor(
    private readonly dataDir: string,
    private readonly sessions: ConvectionSessionService,
    private readonly live?: (sessionId: string) => LiveDiscussionView | null,
    private readonly runs?: ConvectionRunRepository,
  ) {}

  async listRounds(sessionId: string, scope: DiscussionScope,
    budget: ResolvedOutputBudget, cursor?: string, publishedOnly = false) {
    const active = this.live?.(sessionId);
    const session = (!publishedOnly && active?.session) || await this.sessions.require(sessionId);
    const rounds = await readDiscussionRounds(this.dataDir, session, scope, publishedOnly);
    includeActive(rounds, active, scope, publishedOnly);
    const records = new Map((await this.runs?.history() ?? [])
      .filter(run => run.sessionId === sessionId && run.round === scope)
      .map(run => [run.runId, run]));
    const included = new Set(rounds.map(round => round.roundId));
    const recordOnly = [...records.keys()].filter(id => !included.has(id));
    const ordered = rounds.reverse();
    if (recordOnly.length) {
      // A resumed or silent round can fail before any public message is written.
      const startedAt = (round: DiscussionRound) => {
        const run = records.get(round.roundId);
        return run ? Date.parse(run.startedAt) : round.messages[0]?.timestamp ?? 0;
      };
      ordered.push(...recordOnly.map(id => emptyRecordedRound(id, scope)));
      ordered.sort((left, right) => startedAt(right) - startedAt(left));
    }
    const offset = cursor ? ordered.findIndex(round => round.roundId === cursor) + 1 : 0;
    if (cursor && offset === 0) throw discussionError('CONVECTION_ROUND_CURSOR_INVALID',
      '对流轮次游标无效或已过期');
    const page = ordered.slice(offset, offset + (budget.items ?? 20));
    return { sessionId, scope, items: page.map(round => {
      const recorded = records.get(round.roundId);
      const status = active?.round === scope && active.runId === round.roundId ? 'running' : recorded?.status ?? 'unknown';
      return { roundId: round.roundId, preciseIdentity: round.preciseIdentity,
        archived: round.archived, messageCount: round.messages.length,
        opening: round.messages[0]?.content.slice(0, 200) ?? '', status, complete: completion(status),
        ...(recorded?.seatResults ? { seatResults: recorded.seatResults } : {}) };
    }), truncated: offset + page.length < ordered.length,
    ...(offset + page.length < ordered.length ? {
      nextCursor: page.at(-1)?.roundId,
    } : {}) };
  }

  async readRound(sessionId: string, roundId: string, scope: DiscussionScope,
    budget: ResolvedOutputBudget, publishedOnly = false) {
    const active = this.live?.(sessionId);
    const session = (!publishedOnly && active?.session) || await this.sessions.require(sessionId);
    const rounds = await readDiscussionRounds(this.dataDir, session, scope, publishedOnly);
    includeActive(rounds, active, scope, publishedOnly);
    const candidate = await this.runs?.get(sessionId, roundId);
    const record = candidate?.round === scope ? candidate : undefined;
    const round = rounds.find(item => item.roundId === roundId)
      ?? (record && emptyRecordedRound(roundId, scope));
    if (!round) throw discussionError('CONVECTION_ROUND_NOT_FOUND', '对流轮次不存在');
    const running = active?.round === scope && active.runId === roundId;
    const selected = round.messages.slice(-(budget.items ?? 20));
    const bounded = boundMessages(selected, budget.textChars ?? 8_000,
      budget.textLines ?? 160);
    const status = running ? 'running' : record?.status ?? 'unknown';
    return { sessionId, roundId, scope, preciseIdentity: round.preciseIdentity,
      archived: round.archived, status, complete: completion(status),
      messages: bounded.messages,
      ...(record?.seatResults ? { seatResults: record.seatResults } : {}),
      truncated: round.messages.length > selected.length || bounded.truncated,
      ...(running ? { notice: publishedOnly ? '本轮仍在进行，当前仅含已发布的发言。' : '本轮尚未完成；末条发言可能是未落盘草稿。' } : {}),
    };
  }

  async create(input: CreateDiscussionInput): Promise<CreateDiscussionResult> {
    this.validateMembers(input);
    for (const agentId of [input.chairAgentId, ...input.participantAgentIds]) {
      if (!await loadAgent(this.dataDir, agentId)) throw discussionError(
        'CONVECTION_DISCUSSION_AGENT_NOT_FOUND', '对流会议引用的 Agent 不存在', { agentId },
      );
    }
    const session = await this.sessions.create(input);
    return {
      sessionId: session.id, title: session.title, topic: session.topic,
      chairAgentId: session.chairAgentId,
      participantAgentIds: [...session.participantAgentIds],
    };
  }

  async list(budget: ResolvedOutputBudget, cursor?: string) {
    const sessions = await this.sessions.list();
    const revision = createHash('sha256').update(JSON.stringify(sessions.map(session => [
      session.id, session.updatedAt,
    ]))).digest('hex');
    const offset = readCursor(cursor, revision);
    const limit = budget.items ?? 20;
    const page = sessions.slice(offset, offset + limit);
    const nextOffset = offset + page.length;
    return {
      items: page.map(session => ({ sessionId: session.id, title: session.title,
        topic: session.topic, chairAgentId: session.chairAgentId,
        participantAgentIds: [...session.participantAgentIds],
        messageCount: session.messageCount, updatedAt: session.updatedAt })),
      truncated: nextOffset < sessions.length,
      ...(nextOffset < sessions.length ? {
        nextCursor: Buffer.from(JSON.stringify({ revision, offset: nextOffset })).toString('base64url'),
      } : {}),
    };
  }

  async read(sessionId: string, budget: ResolvedOutputBudget,
    scope: 'public' | 'chair' = 'public', publishedOnly = false): Promise<DiscussionView> {
    const active = this.live?.(sessionId);
    const session = (!publishedOnly && active?.session) || await this.sessions.require(sessionId);
    return this.project(session, budget, scope, publishedOnly, active);
  }

  /** Human conference SSE starts buffering at this synchronous read, before catalog or disk IO. */
  captureActiveConference(sessionId: string) {
    const active = this.live?.(sessionId);
    if (!active) return undefined;
    const { session } = active;
    const budget = { items: 30, textChars: 16_000, textLines: 320 };
    const live = this.project(session, budget, 'public', false, active, true);
    const publicMessages = convectionDisplayMessages(session);
    const lastPublic = publicMessages.at(-1);
    // A completed public reply is appended before its save and agent-done frame. Keep that row
    // addressable by the pending done frame, including repeated seats of the same participant.
    if (active.round === 'public' && active.startedStep !== undefined && session.runPlan
      && session.runPlan.currentStepIndex > active.startedStep && lastPublic?.runId === active.runId
      && lastPublic.agentId === active.speakingAgentId && !lastPublic.execution) {
      publicMessages[publicMessages.length - 1] = { ...lastPublic, execution: { status: 'running' } };
    }
    const chairMessages = convectionChairDisplayMessages(session);
    const lastChair = chairMessages.at(-1);
    const chairWriting = active.round === 'chair' && active.speakingAgentId
      && lastChair?.role === 'assistant' && lastChair.runId === active.runId;
    const chairLive = active.round === 'chair' ? this.project(session, budget, 'chair', false,
      chairWriting ? { ...active, draft: '' } : active, true) : undefined;
    return structuredClone({ live, chairLive, runPlan: session.runPlan,
      activeTranscript: { publicMessages, chairMessages: chairWriting
        ? [...chairMessages.slice(0, -1), { ...lastChair, streaming: true }] : chairMessages,
        compactionNotice: session.compactionNotice, chairCompactionNotice: session.chairCompactionNotice },
      compactionProgress: session.compactionProgress, chairCompactionProgress: session.chairCompactionProgress });
  }

  savedConference(session: ConvectionSessionData) {
    return this.project(session, { items: 30, textChars: 16_000, textLines: 320 }, 'public', false);
  }

  private project(session: ConvectionSessionData, budget: ResolvedOutputBudget,
    scope: 'public' | 'chair', publishedOnly: boolean, active?: LiveDiscussionView | null, completeDraft = false): DiscussionView {
    const limit = budget.items ?? 20;
    const source: DiscussionView['messages'] = scope === 'chair'
      ? session.chairMessages.map(message => ({ speaker: message.role, content: message.content }))
      : session.publicMessages.flatMap(message => {
        const content = publishedOnly ? publicConvectionSpeech(message) : message.content;
        return content === undefined ? [] : [{ speaker: message.speaker, content, timestamp: message.timestamp }];
      });
    const draft = !publishedOnly && active?.round === scope && active.draft
      ? { speaker: active.speaker, content: active.draft, complete: false } : undefined;
    if (draft && !completeDraft) source.push(draft);
    const selected = source.slice(-limit);
    const bounded = boundMessages(selected, budget.textChars ?? 8_000, budget.textLines ?? 160);
    // Feed deltas append to the entire current text. Budgeting this draft would discard its prefix on refresh.
    if (draft && completeDraft) bounded.messages.push(draft);
    return {
      sessionId: session.id, title: session.title, topic: session.topic,
      chairAgentId: session.chairAgentId,
      participantAgentIds: [...session.participantAgentIds],
      messages: bounded.messages,
      truncated: source.length > selected.length || bounded.truncated,
      ...(scope === 'chair' ? { empty: source.length === 0 } : {}),
      ...(active && (!publishedOnly || active.round === scope) ? { activeRound: { round: active.round, runId: active.runId },
        notice: publishedOnly ? '本轮仍在进行，当前仅含已发布的发言。' : '会议成员尚未完全回复完成；以上是当前快照，末条发言可能被截断。' } : {}),
    };
  }

  private validateMembers(input: CreateDiscussionInput): void {
    const members = input.participantAgentIds;
    if (members.length < 1 || members.length > 12
      || new Set(members).size !== members.length
      || members.includes(input.chairAgentId)) {
      throw discussionError(
        'CONVECTION_DISCUSSION_MEMBER_INVALID',
        '对流会议需要 1–12 个不重复的参与者，主席不能同时作为参与者',
      );
    }
  }
}

function emptyRecordedRound(roundId: string, scope: DiscussionScope): DiscussionRound {
  return { roundId, scope, preciseIdentity: true, archived: false, messages: [] };
}

function completion(status: string): boolean | null {
  if (status === 'unknown') return null;
  return status === 'completed';
}

function includeActive(rounds: DiscussionRound[], active: LiveDiscussionView | null | undefined,
  scope: DiscussionScope, publishedOnly: boolean): void {
  if (!active || active.round !== scope) return;
  let round = rounds.find(item => item.roundId === active.runId);
  if (!round) {
    round = { roundId: active.runId, scope, preciseIdentity: true,
      archived: false, messages: !publishedOnly && active.message
        ? [{ speaker: '人类', content: active.message }] : [] };
    rounds.push(round);
  }
  if (!publishedOnly && active.draft) round.messages.push({ speaker: active.speaker,
    content: active.draft, complete: false });
}

function readCursor(cursor: string | undefined, revision: string): number {
  if (cursor === undefined) return 0;
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      revision?: unknown; offset?: unknown;
    };
    if (value.revision === revision && Number.isSafeInteger(value.offset)
      && (value.offset as number) >= 0) return value.offset as number;
  } catch { /* Invalid cursors are reported below. */ }
  throw frameworkError({ code: 'CONVECTION_DISCUSSION_CURSOR_INVALID', kind: 'conflict',
    message: '会议目录游标无效或已经过期', source: 'convection.discussions', retryable: false });
}

function boundMessages<T extends { content: string }>(
  messages: T[], maxChars: number, maxLines: number,
): { messages: T[]; truncated: boolean } {
  let chars = 0;
  let lines = 0;
  const result: T[] = [];
  for (const message of [...messages].reverse()) {
    const nextLines = message.content.split('\n').length;
    if (chars + message.content.length > maxChars || lines + nextLines > maxLines) {
      const remainingChars = maxChars - chars;
      const remainingLines = maxLines - lines;
      if (remainingChars > 0 && remainingLines > 0) {
        const content = message.content.split('\n').slice(-remainingLines).join('\n')
          .slice(-remainingChars);
        result.push({ ...message, content });
      }
      return { messages: result.reverse(), truncated: true };
    }
    result.push(message);
    chars += message.content.length;
    lines += nextLines;
  }
  return { messages: result.reverse(), truncated: false };
}

function discussionError(
  code: string, message: string, details?: Record<string, unknown>,
) {
  return frameworkError({ code, kind: 'validation', message,
    source: 'convection.discussions', retryable: false, details });
}
