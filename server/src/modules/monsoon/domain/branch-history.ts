import { randomUUID } from 'node:crypto';

const ownedReferences = new Set(['memberId', 'runId', 'runtimeId', 'requestId', 'reportId', 'messageId',
  'assistantId', 'sourceMessageId', 'humanInputId', 'sourceRunId', 'inputRunId', 'inputId',
  'markerId', 'delegateId', 'toolCallId']);
const idLists = new Set(['inputIncludedIds', 'includedIds', 'deletedMessageIds', 'reportIds', 'inputSkipped']);
const objectsWithId = new Set(['members', 'run', 'reports', 'messages', 'humanInputs', 'images', 'event', 'toolCalls']);
const delegationTools = new Set(['start_delegation', 'inspect_delegation', 'wait_delegation', 'accept_delegation',
  'instruct_delegation', 'pause_delegation', 'resume_delegation', 'delegation_report']);

/** Collect identities before rewriting. Free-form text and globally owned assets retain their original meaning. */
export class BranchHistoryIds {
  readonly values: Map<string, string>;
  private readonly delegationCalls = new Set<string>();

  constructor(existing: ReadonlyMap<string, string>) { this.values = new Map(existing); }

  allocate(id: string): string {
    const existing = this.values.get(id);
    if (existing) return existing;
    const fresh = randomUUID();
    this.values.set(id, fresh);
    return fresh;
  }

  collect(value: unknown, context = ''): void {
    if (Array.isArray(value)) {
      for (const item of value) {
        if (idLists.has(context) && typeof item === 'string') this.allocate(item);
        else this.collect(item, context);
      }
    } else if (object(value)) {
      this.collectLegacyDelegation(value);
      for (const [key, item] of Object.entries(value)) {
        if (key === 'toolImages' || key === 'reasoningEnvelope' || key === 'args' || key === 'params') continue;
        if (typeof item === 'string' && item && (ownedReferences.has(key) || key === 'id' && objectsWithId.has(context))) {
          this.allocate(item);
        } else this.collect(item, key);
      }
    }
  }

  /** Old sessions can have a tool receipt without a matching record in the delegation service. */
  private collectLegacyDelegation(value: Record<string, unknown>) {
    const name = value.tool ?? value.toolName ?? value.name;
    const paired = value.role === 'tool' && typeof value.toolCallId === 'string' && this.delegationCalls.has(value.toolCallId);
    if (typeof name === 'string' && delegationTools.has(name) || paired) {
      if (typeof value.id === 'string' && 'arguments' in value) this.delegationCalls.add(value.id);
      const args = value.args ?? value.params ?? value.arguments;
      const parsedArgs = typeof args === 'string' ? jsonObject(args) : args;
      if (object(parsedArgs) && typeof parsedArgs.delegationId === 'string') this.allocate(parsedArgs.delegationId);
      const result = jsonObject(value.result ?? value.content);
      if (result && value.ok !== false && value.status !== 'error') {
        const record = object(result.record) ? result.record : result;
        if (typeof record.id === 'string') this.allocate(record.id);
        if (typeof record.delegationId === 'string') this.allocate(record.delegationId);
        if (Array.isArray(record.reports)) {
          for (const report of record.reports) if (object(report)) {
            if (typeof report.id === 'string') this.allocate(report.id);
            if (Array.isArray(report.receiptIds)) for (const id of report.receiptIds) {
              if (typeof id === 'string') this.allocate(id);
            }
          }
        }
      }
    }
    if ((value.origin === 'framework' || value.role === 'assistant') && typeof value.content === 'string') {
      const framed = jsonObject(value.content);
      if (framed?.type === 'tool_result' || framed?.type === 'tool_call') this.collectLegacyDelegation(framed);
    }
  }

  rewrite<T>(value: T): T {
    return this.walk(value) as T;
  }

  rewriteIds(ids: string[] | undefined): string[] | undefined {
    return ids?.map(id => this.allocate(id));
  }

  private walk(value: unknown, key = '', parent?: Record<string, unknown>): unknown {
    if (key === 'toolImages' || key === 'reasoningEnvelope' || key === 'modelHistoryState') return value;
    if (Array.isArray(value)) return value.map(item => this.walk(item, key));
    if (object(value)) return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, this.walk(item, name, value)]));
    if (typeof value !== 'string') return value;
    if (key === 'reportIds' && /^\s*\[/.test(value)) {
      let ids: unknown;
      try { ids = JSON.parse(value); } catch { return value; }
      if (Array.isArray(ids)) return JSON.stringify(this.walk(ids, key));
    }
    if (key === 'id' || /(?:Id|Ids)$/.test(key) || idLists.has(key)) return this.values.get(value) ?? value;
    if (key === 'arguments' || key === 'result' || key === 'content' &&
      (parent?.role === 'tool' || parent?.type === 'tool_result')) return this.jsonText(value);
    if (key === 'content' && (parent?.origin === 'framework' || parent?.role === 'assistant') &&
      /^\s*\{/.test(value)) {
      // Text-mode tool envelopes carry their inner result as a second JSON string.
      try {
        const frame = JSON.parse(value);
        if (frame?.type === 'tool_result' || frame?.type === 'tool_call') return this.jsonText(value);
      } catch { /* User-facing prose can begin with an opening brace. */ }
    }
    if (key === 'content' && /^\[(?:Agent 团队|工作队)/.test(value)) {
      const lines = value.split('\n');
      const internalPrefix = /^\[(?:Agent 团队|工作队)内部消息 id=/.exec(lines[0]!)?.[0];
      if (lines.length > 1 && lines[0]!.includes('framework event')) lines[1] = this.jsonText(lines[1]!);
      else if (internalPrefix) {
        const metadata = lines[0]!.slice(internalPrefix.length);
        lines[0] = internalPrefix + metadata.replace(/[a-zA-Z0-9_-]+/g, part => this.values.get(part) ?? part);
      }
      return lines.join('\n');
    }
    return value;
  }

  private jsonText(text: string): string {
    if (!/^\s*[[{]/.test(text)) return text;
    let data: unknown;
    try { data = JSON.parse(text); } catch { return text; }
    const rewritten = this.walk(data);
    return JSON.stringify(data) === JSON.stringify(rewritten) ? text : JSON.stringify(rewritten);
  }
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function jsonObject(text: unknown): Record<string, unknown> | undefined {
  if (typeof text !== 'string' || !/^\s*\{/.test(text)) return;
  try { const value: unknown = JSON.parse(text); return object(value) ? value : undefined; }
  catch { return; }
}
