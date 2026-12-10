import type { ChatMessage, ToolStep } from '../../types';
import type { CollaborationActivity } from './collaboration-timeline';
import type { InheritedDelegation } from '../../../server/src/shared/monsoon-branch-history.js';

export interface ExternalAssignmentFocus {
  id: string;
  objective?: string;
  tool?: ToolStep;
}

type ActivityStage = CollaborationActivity['stage'];
type AssignmentStatus = ActivityStage | 'queued' | 'running' | 'waiting' | 'paused' | 'recorded';

interface SavedReport {
  id: string;
  kind: 'information' | 'question' | 'delivery' | 'failure';
  revision: number;
  text: string;
  receiptIds: string[];
  partial: boolean;
}

interface SavedStatus {
  revision: number;
  status: AssignmentStatus;
}

export interface ExternalAssignment {
  copied?: boolean;
  inherited?: InheritedDelegation;
  id: string;
  feature?: string;
  objective?: string;
  tool?: ToolStep;
  route?: CollaborationActivity;
  events: readonly CollaborationActivity[];
  reports: readonly SavedReport[];
  status: AssignmentStatus;
  finished: boolean;
  updatedAt: string;
}

type Evidence = Omit<ExternalAssignment, 'status' | 'finished' | 'reports' | 'events'> & {
  savedStatus?: SavedStatus; events: CollaborationActivity[]; reports: Map<string, SavedReport>;
};

const statuses = new Map<string, AssignmentStatus>([
  ['queued', 'queued'], ['running', 'running'], ['waiting', 'waiting'], ['question', 'question'],
  ['delivery', 'delivery'], ['failed', 'failure'], ['paused', 'paused'], ['completed', 'accepted'],
]);

const resultTools = new Set(['start_delegation', 'inspect_delegation', 'wait_delegation', 'accept_delegation',
  'instruct_delegation', 'pause_delegation', 'resume_delegation']);

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function parse(value: string | undefined): Record<string, unknown> | undefined {
  if (!value) return;
  try { return object(JSON.parse(value)); }
  catch { return; }
}

function string(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function savedReport(value: unknown): SavedReport | undefined {
  const raw = object(value);
  if (!raw) return;
  const { kind, revision, receiptIds } = raw;
  const id = string(raw.id);
  const text = string(raw.text);
  if (!id || !text || typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1
    || (kind !== 'information' && kind !== 'question' && kind !== 'delivery' && kind !== 'failure')) return;
  return { id, kind, revision, text, partial: raw.partial === true,
    receiptIds: Array.isArray(receiptIds) ? receiptIds.flatMap(entry => string(entry) ?? []) : [] };
}

function addReport(evidence: Evidence, value: unknown) {
  const report = savedReport(value);
  if (!report) return;
  const previous = evidence.reports.get(report.id);
  if (!previous || (previous.partial && !report.partial)) evidence.reports.set(report.id, report);
}

function savedToolRecord(tool: ToolStep): { id: string; feature?: string; record: Record<string, unknown> } | undefined {
  if (tool.status !== 'done' || !resultTools.has(tool.tool)) return;
  const result = parse(tool.result);
  const record = tool.tool === 'wait_delegation' ? object(result?.record) : result;
  const id = string(record?.id);
  if (!record || !id) return;
  const feature = string(record.feature);
  if (tool.tool === 'start_delegation') {
    const requested = string(tool.args.feature);
    if (!requested || (feature && feature !== requested)) return;
    return { id, feature: requested, record };
  }
  if (id !== tool.args.delegationId) return;
  return { id, feature, record };
}

function addTool(item: Evidence, tool: ToolStep, record: Record<string, unknown>, timestamp: string) {
  const { status: rawStatus, revision, reports } = record;
  const status = typeof rawStatus === 'string' ? statuses.get(rawStatus) : undefined;
  if (status && typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 1
    && (!item.savedStatus || revision > item.savedStatus.revision)) item.savedStatus = { status, revision };
  if (tool.tool === 'start_delegation') item.tool ??= tool;
  item.objective ??= string(item.tool?.args.objective) ?? string(record.objective);
  if (Array.isArray(reports)) for (const report of reports) addReport(item, report);
  if (timestamp > item.updatedAt) item.updatedAt = timestamp;
}

function activityStatus(events: readonly CollaborationActivity[], saved: SavedStatus | undefined): AssignmentStatus {
  // Progress reports do not change an outstanding question, delivery, failure, or acceptance.
  const latest = events.at(-1);
  if (saved && (!latest || saved.revision >= latest.sequence)) return saved.status;
  if (latest?.stage !== 'progress') return latest?.stage ?? 'recorded';
  const decisive = events.findLast(event => event.stage !== 'progress' && event.stage !== 'dispatched');
  if (saved && (!decisive || saved.revision >= decisive.sequence)) {
    if (saved.status === 'question' || saved.status === 'delivery' || saved.status === 'failure'
      || saved.status === 'accepted' || saved.status === 'paused') return saved.status;
    return 'progress';
  }
  return decisive?.stage ?? 'progress';
}

/** Index the session snapshot by delegation ID. Only paired, successful tool records add saved details. */
export function projectExternalAssignments(activities: readonly CollaborationActivity[], messages: readonly ChatMessage[],
  focus?: ExternalAssignmentFocus, inherited: readonly InheritedDelegation[] = []): ExternalAssignment[] {
  const entries = new Map<string, Evidence>();
  const get = (id: string) => {
    const existing = entries.get(id);
    if (existing) return existing;
    const item: Evidence = { id, events: [], reports: new Map(), updatedAt: '' };
    entries.set(id, item);
    return item;
  };
  for (const event of activities) {
    const item = get(event.collaborationId);
    item.events.push(event);
    if (event.stage === 'dispatched') {
      item.route = event;
      item.feature = event.target.feature;
    }
    if (event.timestamp > item.updatedAt) item.updatedAt = event.timestamp;
  }
  const inspect = (tool: ToolStep, timestamp: string, copied = false) => {
    const match = savedToolRecord(tool);
    if (!match) return;
    const item = entries.get(match.id);
    if (item?.feature && match.feature && item.feature !== match.feature) return;
    // Older histories can have a successful dispatch receipt without an activity snapshot.
    const entry = item ?? (tool.tool === 'start_delegation' ? get(match.id) : undefined);
    if (!entry) return;
    if (copied) entry.copied = true;
    entry.feature ??= match.feature;
    addTool(entry, tool, match.record, timestamp);
  };
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    for (const tool of message.toolSteps ?? []) inspect(tool, message.timestamp, message.branchHistory);
    const call = message.toolCall;
    if (call?.status === 'success') inspect({ tool: call.toolName, args: call.params, result: call.result, status: 'done' },
      message.timestamp, message.branchHistory);
    for (const context of message.nativeContext ?? []) {
      if (context.role !== 'user' || context.origin !== 'framework' || !context.content.includes('"delegation_report"')) continue;
      const frame = parse(context.content);
      if (frame?.type !== 'tool_result' || frame.name !== 'delegation_report' || typeof frame.ok !== 'boolean') continue;
      const report = parse(typeof frame.content === 'string' ? frame.content : undefined);
      const id = string(report?.delegationId);
      const entry = id ? entries.get(id) : undefined;
      if (entry) addReport(entry, report);
    }
  }
  if (focus?.tool && savedToolRecord(focus.tool)?.id === focus.id) inspect(focus.tool, '');
  const focused = focus && entries.get(focus.id);
  if (focused && focus.objective) focused.objective ??= focus.objective;
  for (const snapshot of inherited) {
    const item = get(snapshot.id);
    item.copied = true;
    item.inherited = snapshot;
    item.feature = snapshot.feature;
    item.objective = snapshot.objective;
    item.savedStatus = { revision: snapshot.revision, status: statuses.get(snapshot.status) ?? 'recorded' };
    item.updatedAt = snapshot.updatedAt;
    for (const report of snapshot.reports) addReport(item, report);
  }
  return [...entries.values()].map(({ savedStatus, events, reports, ...item }) => {
    events.sort((a, b) => a.sequence - b.sequence || a.timestamp.localeCompare(b.timestamp));
    const stage = activityStatus(events, savedStatus);
    const status = stage === 'recorded' && item.tool ? 'dispatched' : stage;
    return { ...item, route: item.route ?? events[0], events, status,
      reports: [...reports.values()].sort((a, b) => b.revision - a.revision),
      finished: status === 'accepted' || status === 'failure' };
  }).sort((a, b) => Number(a.finished) - Number(b.finished) || b.updatedAt.localeCompare(a.updatedAt));
}
