import type { ModuleMethodHandler, ModuleMethodManifest } from '../../../engine/collaboration/contracts.js';
import { frameworkError } from '../../../engine/shared/framework-error.js';
import type { FileMonsoonSessionRepository } from '../infrastructure/session-repository.js';
import type { FileMonsoonTurnJournal } from '../infrastructure/turn-journal.js';
import type { SessionWriteMode } from '../domain/session.js';
import { isMonsoonBranchTargetId, type MonsoonSession } from '../domain/session.js';
import type { CurrentInputEstimate } from '../../../engine/shared/model-request-usage.js';
import type { CollaborationActivityReader } from '../../../engine/collaboration/activity.js';
import { isMonsoonCollaborationMode, type MonsoonCollaborationMode } from '../../../shared/monsoon-collaboration.js';
import { compareMonsoonSessionOrder, isMonsoonSessionTier } from '../../../shared/monsoon-session-organization.js';

export interface MonsoonSessionPorts {
  readBranchDelegations?: (agentId: string, sessionId: string) => Promise<import('../../../shared/monsoon-branch-history.js').InheritedDelegation[]>;
  workRecords?: import('../application/work-record-query.js').MonsoonWorkRecordQuery;
  sessions: FileMonsoonSessionRepository;
  journal: FileMonsoonTurnJournal;
  collaborationActivity?: CollaborationActivityReader;
  preview?: (session: MonsoonSession, model?: string) => Promise<MonsoonSession & { currentInput?: CurrentInputEstimate }>;
}

export function monsoonSessionManifests(): ModuleMethodManifest[] {
  const names = [
    ['createSession', 'design'], ['listSessions', 'observe'], ['readSession', 'observe'],
    ['replaceSession', 'design'], ['deleteSession', 'administer'],
    ['previewInput', 'observe'],
    ['markSessionRead', 'design'], ['setCollaborationMode', 'design'],
    ['openSession', 'design'], ['setSessionTier', 'design'], ['branchSession', 'design'],
  ] as const;
  return names.map(([id, permission]) => ({ id,
    kind: permission === 'observe' ? 'query' : 'command', permission,
    audiences: id === 'openSession' ? ['human'] : ['human', 'internal'],
    inputSchema: { type: 'object', additionalProperties: false }, output: { mode: 'inline' },
  }));
}

export function monsoonSessionHandlers(ports: MonsoonSessionPorts): Record<string, ModuleMethodHandler> {
  const { sessions, journal } = ports;
  const preview = async (session: MonsoonSession, model?: string):
    Promise<MonsoonSession & { currentInput?: CurrentInputEstimate }> => {
    if (!ports.preview) return session;
    const { currentInput } = await ports.preview(structuredClone(session), model);
    await sessions.cacheInputEstimate(session, currentInput);
    return { ...session, currentInput };
  };
  return {
    openSession: { parse: value => lookup(value, true),
      invoke: (_context, input) => {
        const { agentId, sessionId } = input as { agentId: string; sessionId: string };
        return sessions.organize(agentId, sessionId, 'open');
      } },
    setSessionTier: { parse: parseTier,
      invoke: (_context, input) => {
        const { agentId, sessionId, tier } = input as ReturnType<typeof parseTier>;
        return sessions.organize(agentId, sessionId, tier);
      } },
    branchSession: { parse: parseBranch,
      invoke: (_context, input) => {
        const { agentId, sessionId, targetId } = input as ReturnType<typeof parseBranch>;
        return sessions.branch(agentId, sessionId, targetId);
      } },
    setCollaborationMode: { parse: parseCollaborationMode,
      invoke: async (_context, input) => {
        const { agentId, sessionId, collaborationMode } = input as {
          agentId: string; sessionId: string; collaborationMode: MonsoonCollaborationMode;
        };
        return sessions.setCollaborationMode(agentId, sessionId, collaborationMode);
      } },
    markSessionRead: { parse: parseRead,
      invoke: async (_context, input) => {
        const { agentId, sessionId, lastReadAt } = input as { agentId: string; sessionId: string; lastReadAt: string };
        return sessions.markRead(agentId, sessionId, lastReadAt);
      } },
    createSession: { parse: value => record(value),
      invoke: async (_context, input) => preview(await sessions.create(input)) },
    listSessions: { parse: value => lookup(value, false),
      invoke: async (_context, input) => {
        const agentId = (input as { agentId: string }).agentId;
        return (await sessions.list(agentId)).sort(compareMonsoonSessionOrder);
      } },
    previewInput: { parse: parsePreview,
      invoke: async (_context, input) => {
        const { agentId, sessionId, model } = input as { agentId: string; sessionId: string; model?: string };
        const session = await sessions.get(agentId, sessionId);
        return session ? (await preview(session, model) as MonsoonSession & { currentInput?: CurrentInputEstimate }).currentInput ?? null : null;
      } },
    readSession: { parse: value => lookup(value, true),
      invoke: async (_context, input) => {
        const { agentId, sessionId } = input as { agentId: string; sessionId: string };
        const session = await sessions.get(agentId, sessionId);
        if (!session) return null;
        return { ...await preview(session),
          ...(session.branchedFromSessionId && ports.readBranchDelegations
            ? { inheritedDelegations: await ports.readBranchDelegations(agentId, sessionId) } : {}),
          pendingRuns: await journal.pending(agentId, sessionId, session.messages, true, session.deletedMessageIds) };
      } },
    replaceSession: { parse: parseReplace,
      invoke: async (_context, input) => {
        const item = input as { agentId: string; sessionId: string; session: Record<string, unknown>;
          expectedRevision: number; mode: SessionWriteMode };
        const saved = await sessions.replace({ ...item.session, agentId: item.agentId, id: item.sessionId },
          item.expectedRevision, item.mode);
        return item.mode === 'content' ? preview(saved) : saved;
      } },
    deleteSession: { parse: value => lookup(value, true),
      invoke: async (_context, input) => {
        const { agentId, sessionId } = input as { agentId: string; sessionId: string };
        await sessions.delete(agentId, sessionId);
        return { ok: true };
      } },
  };
}

function parseTier(value: unknown) {
  const { tier, ...identity } = record(value);
  if (!isMonsoonSessionTier(tier)) throw invalid();
  return { ...sessionIdentity(identity), tier };
}

function parseBranch(value: unknown) {
  const { targetId, ...identity } = record(value);
  if (!isMonsoonBranchTargetId(targetId) || targetId === identity.sessionId) throw invalid();
  return { ...sessionIdentity(identity), targetId };
}

function sessionIdentity(value: Record<string, unknown>) {
  if (Object.keys(value).some(key => !['agentId', 'sessionId'].includes(key))) throw invalid();
  return { agentId: id(value.agentId), sessionId: id(value.sessionId) };
}

function parseCollaborationMode(value: unknown) {
  const item = record(value);
  if (Object.keys(item).some(key => !['agentId', 'sessionId', 'collaborationMode'].includes(key))
    || !isMonsoonCollaborationMode(item.collaborationMode)) throw invalid();
  return { agentId: id(item.agentId), sessionId: id(item.sessionId), collaborationMode: item.collaborationMode };
}

function parseRead(value: unknown) {
  const item = record(value);
  if (Object.keys(item).some(key => !['agentId', 'sessionId', 'lastReadAt'].includes(key))
    || typeof item.lastReadAt !== 'string' || !Number.isFinite(Date.parse(item.lastReadAt))) throw invalid();
  return { agentId: id(item.agentId), sessionId: id(item.sessionId), lastReadAt: item.lastReadAt };
}

function parsePreview(value: unknown) {
  const item = record(value);
  if (Object.keys(item).some(key => !['agentId', 'sessionId', 'model'].includes(key))
    || (item.model !== undefined && (typeof item.model !== 'string' || item.model.length > 500))) throw invalid();
  return { agentId: id(item.agentId), sessionId: id(item.sessionId), model: item.model };
}

function parseReplace(value: unknown) {
  const item = record(value);
  if (Object.keys(item).some(key => !['agentId', 'sessionId', 'session',
    'expectedRevision', 'mode'].includes(key))) throw invalid();
  if (!Number.isInteger(item.expectedRevision) ||
    !['content', 'rename', 'read'].includes(String(item.mode))) throw invalid();
  const session = record(item.session);
  if (item.mode === 'read' && (typeof session.lastReadAt !== 'string'
    || !Number.isFinite(Date.parse(session.lastReadAt)))) throw invalid();
  return { agentId: id(item.agentId), sessionId: id(item.sessionId),
    session, expectedRevision: item.expectedRevision as number,
    mode: item.mode };
}

function lookup(value: unknown, session: boolean) {
  const item = record(value);
  if (session) return sessionIdentity(item);
  if (Object.keys(item).some(key => key !== 'agentId')) throw invalid();
  return { agentId: id(item.agentId) };
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  return value as Record<string, unknown>;
}

function id(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/.test(value)) {
    throw invalid();
  }
  return value;
}

function invalid(): never {
  throw frameworkError({ code: 'MONSOON_SESSION_INPUT_INVALID', kind: 'validation',
    message: '季风会话参数无效', source: 'monsoon.sessions', retryable: false });
}
