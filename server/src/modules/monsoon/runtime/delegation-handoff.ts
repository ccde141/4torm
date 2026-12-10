import type { ConversationReportHandoff } from '../../../engine/conversation/report-handoff.js';
import {
  formatTextToolResult, parseTextToolResponse, parseTextToolResult,
} from '../../../engine/shared/text-tool-protocol.js';
import type { ContextMessage } from '../../../engine/shared/types.js';
import type {
  MonsoonDelegationOwner, MonsoonDelegationPort, MonsoonDelegationReport,
} from '../application/delegation-port.js';
import { FileMonsoonSessionRepository } from '../infrastructure/session-repository.js';
import { FileMonsoonTurnJournal } from '../infrastructure/turn-journal.js';

const REPORT_TOOL = 'delegation_report';
export const WAIT_DELEGATION = 'wait_delegation';

/** Per-turn subscription and model-context delivery. The delegation engine owns report state. */
export function createMonsoonDelegationHandoff(
  port: MonsoonDelegationPort,
  dataDir: string,
  owner: MonsoonDelegationOwner,
): ConversationReportHandoff {
  const listeners = new Set<() => void>();
  const stop = port.subscribe(owner, update => {
    if (update.progress && !update.wake) return;
    for (const listener of listeners) listener();
  });
  let evidence: Promise<Set<string>> | undefined;
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    async state() {
      const snapshot = await port.snapshot(owner);
      return { outstanding: snapshot.outstanding, ready: snapshot.reports.some(actionable) };
    },
    async beforeModel(context) {
      const { reports } = await port.snapshot(owner);
      const ready = reports.filter(actionable);
      if (!ready.length) return;
      const alreadyCaptured = await (evidence ??= readSavedReports(dataDir, owner));
      const inContext = readReportKeys(context);
      const fresh = ready.filter(report => {
        const key = reportKey(report.delegationId, report.id);
        return !alreadyCaptured.has(key) && !inContext.has(key);
      });
      return {
        messages: fresh.map(reportMessage),
        async commit() {
          const revisions = new Map<string, number>();
          for (const report of ready) revisions.set(report.delegationId,
            Math.max(revisions.get(report.delegationId) ?? 0, report.revision));
          for (const [id, revision] of revisions) await port.acknowledge(owner, id, revision);
        },
      };
    },
    close() { stop(); listeners.clear(); },
  };
}

function actionable(report: MonsoonDelegationReport): boolean { return report.kind !== 'information'; }

function reportMessage(report: MonsoonDelegationReport): ContextMessage {
  const content = formatTextToolResult(REPORT_TOOL, JSON.stringify({
    ...report, sender: { ...(report.sender ?? { role: 'framework' }), feature: report.feature },
  }), report.kind !== 'failure');
  return { role: 'user', origin: 'framework', content };
}

function reportKey(delegationId: string, id: string): string {
  return JSON.stringify([delegationId, id]);
}

/** Only our explicit frame or the paired result of the wait tool can prove delivery. */
export function readReportKeys(messages: readonly unknown[]): Set<string> {
  const result = new Set<string>();
  let nativeWaitIds = new Set<string>();
  let awaitingTextWait = false;
  for (const message of messages) {
    if (!record(message) || typeof message.content !== 'string') continue;
    if (message.role === 'assistant') {
      nativeWaitIds = new Set(Array.isArray(message.toolCalls) ? message.toolCalls.flatMap(call =>
        record(call) && call.name === WAIT_DELEGATION && typeof call.id === 'string' ? [call.id] : []) : []);
      const textCall = message.content.includes(WAIT_DELEGATION) ? parseTextToolResponse(message.content) : undefined;
      awaitingTextWait = textCall?.kind === 'tool-call' && textCall.name === WAIT_DELEGATION;
    } else if (message.role === 'tool' && typeof message.toolCallId === 'string') {
      if (nativeWaitIds.delete(message.toolCallId) && message.toolOk !== false) waitKeys(result, message.content);
    } else {
      const tool = message.role === 'user' ? parseTextToolResult(message.content) : undefined;
      if (tool?.name === REPORT_TOOL && message.origin === 'framework') {
        const body = readJson(tool.content);
        if (record(body) && typeof body.delegationId === 'string' && typeof body.id === 'string') {
          result.add(reportKey(body.delegationId, body.id));
        }
      } else if (tool?.name === WAIT_DELEGATION && tool.ok && awaitingTextWait && message.origin !== 'human') {
        waitKeys(result, tool.content);
      }
      nativeWaitIds.clear();
      awaitingTextWait = false;
    }
  }
  return result;
}

function waitKeys(keys: Set<string>, value: string): void {
  const body = readJson(value);
  if (!record(body) || !record(body.record) || typeof body.record.id !== 'string'
    || !Array.isArray(body.record.reports)) return;
  for (const report of body.record.reports) {
    if (record(report) && report.partial !== true && typeof report.id === 'string' && Number.isSafeInteger(report.wakeRevision)) {
      keys.add(reportKey(body.record.id, report.id));
    }
  }
}

async function readSavedReports(dataDir: string, { agentId, sessionId }: MonsoonDelegationOwner): Promise<Set<string>> {
  const sessions = new FileMonsoonSessionRepository(dataDir);
  const journal = new FileMonsoonTurnJournal(dataDir);
  const session = await sessions.get(agentId, sessionId);
  if (!session) return new Set();
  const captured = new Set<string>();
  const include = (source: unknown) => {
    if (Array.isArray(source)) for (const key of readReportKeys(source)) captured.add(key);
  };
  for (const message of session.messages) include(message.nativeContext);
  for (const run of await journal.pending(agentId, sessionId, session.messages, false, session.deletedMessageIds)) {
    for (const event of run.events) {
      if (event.type === 'input-context' && record(event.checkpoint)) include(event.checkpoint.context);
      if (event.type === 'answer') include(event.nativeContext);
    }
  }
  return captured;
}

function readJson(value: string): unknown {
  try { return JSON.parse(value); } catch { return undefined; }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
