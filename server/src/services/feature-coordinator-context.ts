import type { DelegationRecord, DelegationTurn } from '../engine/delegation/public.js';
import {
  createCompactionCaller, estimateCompactionTokens, summarizeCompactionPrefix,
  type CompactionOptions,
} from '../engine/shared/compaction/index.js';
import { frameworkErrorFromUnknown } from '../engine/shared/framework-error.js';
import type { LLMCaller } from '../engine/shared/react/native-loop.js';
import { parseTextToolResult } from '../engine/shared/text-tool-protocol.js';
import type { ContextMessage } from '../engine/shared/types.js';

const contextPrompt = '整理委托各阶段已核实的事实、工作成果、关键回执标识、未完成事项。保留不确定性，不补写行动。';
const thresholdTokens = 12_000;

export type CoordinatorReceipts = readonly { id: string; fact: unknown }[];
export type CoordinatorToolJournal = ReadonlyMap<number, { name: string; result: string }>;

function timeline(record: DelegationRecord) {
  const base = record.contextBaseRevision ?? 0;
  const clearGeneration = [...record.commands].reverse().find(command => command.contextMode === 'clear')?.generation ?? 0;
  return [
    ...record.commands.slice(0, -1).map(item => ({ ...item, type: '历史指令' })),
    ...record.events.map(item => ({ ...item, type: '运行事实' })),
    ...record.reports.map(item => ({ ...item, type: '已发汇报' })),
    ...record.toolResults.map(item => ({ ...item, type: '已执行动作' })),
  ].filter(item => item.revision > base && item.generation >= clearGeneration)
    .sort((a, b) => a.revision - b.revision);
}

function frameworkContext(content: unknown): ContextMessage {
  return { role: 'user', origin: 'framework', content: JSON.stringify(content) };
}

function taskContext(record: DelegationRecord, receipts: CoordinatorReceipts) {
  return frameworkContext({
    delegationId: record.id, objective: record.objective, access: record.access ?? 'inspect',
    resourceId: record.resourceId ?? record.selectedResourceId,
    ...(record.resourceCreationPending ? { resourceCreationPending: true } : {}),
    latestInstruction: record.commands.at(-1),
    receiptIds: receipts.map(receipt => receipt.id),
    receipts: receipts.slice(-16),
  });
}

function compactionOptions(dataDir: string, model: string, delegationId: string): CompactionOptions {
  return { dataDir, model, kind: 'conversation', prompt: contextPrompt,
    scopeKey: `delegation:${delegationId}`, summaryTokenBudget: 1_800 };
}

/** Only the prompt working set is rebased. Reports, bindings, receipts and history remain verifiable in their stores. */
export async function checkpointCoordinatorContext(dataDir: string, model: string, turn: DelegationTurn,
  receipts: CoordinatorReceipts, nextStep?: string): Promise<void> {
  const record = await turn.readCurrent();
  const prior = record.contextSummary;
  const entries = timeline(record);
  const source = [...(prior ? [frameworkContext(prior)] : []), ...entries.map(frameworkContext)];
  if (!source.length && !nextStep) return;
  let summary: string;
  if (source.length && (estimateCompactionTokens(source) >= 360 || (!nextStep && entries.length > 0))) {
    const options = compactionOptions(dataDir, model, record.id);
    try {
      summary = await summarizeCompactionPrefix({
        ...options, summaryContext: { messages: [taskContext(record, receipts)] },
      }, source, turn.signal);
    } catch (error) {
      if (frameworkErrorFromUnknown(error, 'delegation.coordinator-context').code !== 'COMPACTION_DID_NOT_REDUCE') throw error;
      // A small no-gain checkpoint still preserves every fact, including the earlier summary.
      if (estimateCompactionTokens(source) > thresholdTokens) {
        if (nextStep) await turn.checkpoint(record.contextBaseRevision ?? 0, {
          summary: prior?.summary ?? '已核实的工作保留在运行记录中。', nextStep,
        });
        return;
      }
      summary = source.map(message => message.content).join('\n');
    }
  } else {
    summary = source.map(message => message.content).join('\n') || '尚无已落盘的阶段结果。';
  }
  await turn.checkpoint(record.revision, { summary, ...(nextStep ? { nextStep } : {}) });
}

export function prepareCoordinatorContext(dataDir: string, model: string, turn: DelegationTurn,
  record: DelegationRecord, receipts: CoordinatorReceipts, system: string, llm: LLMCaller,
  liveToolJournal: CoordinatorToolJournal = new Map()) {
  const history = timeline(record).map(item => ({ revision: item.revision, message: frameworkContext(item) }));
  const previousSummary = record.contextSummary ? frameworkContext(record.contextSummary) : undefined;
  const messages: ContextMessage[] = [
    { role: 'system', content: system }, taskContext(record, receipts),
    ...(previousSummary ? [previousSummary] : []), ...history.map(item => item.message),
  ];
  const compactingLlm = createCompactionCaller({
    ...compactionOptions(dataDir, model, record.id), llm,
    protectedPrefixCount: 2, thresholdTokens,
    commit: async plan => {
      const retained = new Set(plan.tail.map(message => message.content));
      const existing = new Map(history.map(entry => [entry.revision, entry.message.content]));
      const compacted = compactedToolResults(plan.prefix);
      const current = await turn.readCurrent();
      // On the next boundary only advance over contiguous persisted entries actually summarized.
      let base = current.contextBaseRevision ?? 0;
      for (const entry of timeline(current)) {
        const text = existing.get(entry.revision);
        if (text === undefined ? !consumeToolResult(compacted, liveToolJournal.get(entry.revision)) : retained.has(text)) break;
        base = entry.revision;
      }
      if (base === (current.contextBaseRevision ?? 0) && !compacted.length) return;
      await turn.checkpoint(base, {
        summary: previousSummary && retained.has(previousSummary.content)
          ? `${record.contextSummary!.summary}\n\n${plan.summary}` : plan.summary,
        nextStep: current.contextSummary?.nextStep,
      });
    },
  });
  return { messages, llm: compactingLlm };
}

function compactedToolResults(messages: readonly ContextMessage[]) {
  const names = new Map<string, string>();
  const results: Array<{ name: string; result: string }> = [];
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) names.set(call.id, call.name);
    if (message.role === 'tool' && message.toolCallId && message.toolOk !== false) {
      const name = names.get(message.toolCallId);
      if (name) results.push({ name, result: message.content });
    }
    if (message.role === 'user') {
      const result = parseTextToolResult(message.content);
      if (result?.ok) results.push({ name: result.name, result: result.content });
    }
  }
  return results;
}

function consumeToolResult(compacted: Array<{ name: string; result: string }>,
  original: { name: string; result: string } | undefined): boolean {
  if (!original) return false;
  const index = compacted.findIndex(result => result.name === original.name && result.result === original.result);
  if (index < 0) return false;
  compacted.splice(index, 1);
  return true;
}
