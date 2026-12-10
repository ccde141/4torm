import { compactMessages, splitCompactionMessages } from '../../../engine/shared/compaction/index.js';
import { saveSession, type ConvectionSessionData, type ConvectionMessage } from '../infrastructure/session-store.js';
import { loadAgent } from '../../../engine/shared/agent-loader.js';
import { publicConvectionSpeech, retainedConvectionRecords } from '../execution/compaction-context.js';
import { buildConvectionChairMessages } from '../execution/request-context.js';

export interface ConvectionSummary {
  summary: string;
  retained: ConvectionMessage[];
}

export function retainedConvectionMessages(messages: readonly ConvectionMessage[]): ConvectionMessage[] {
  const published = publicSummaryInput(messages);
  const plan = splitCompactionMessages(published.messages, {
    mode: 'full', prefixRatio: 1, protectedPrefixCount: 0, recentHumanTurns: 3,
  });
  return plan ? retainedConvectionRecords(published.records, plan) : published.records;
}

function publicSummaryInput(records: readonly ConvectionMessage[]) {
  const published = records.flatMap(record => {
    const content = publicConvectionSpeech(record);
    return content === undefined ? [] : [{ record, message: { role: 'user' as const,
      origin: record.speaker === '人类' ? 'human' as const : 'framework' as const,
      content: `[${record.speaker}] ${content}` } }];
  });
  return { records: published.map(item => item.record), messages: published.map(item => item.message) };
}

export async function summarizeConvectionSession(
  dataDir: string,
  session: ConvectionSessionData,
  signal?: AbortSignal,
): Promise<ConvectionSummary> {
  const chair = await loadAgent(dataDir, session.chairAgentId);
  if (!chair) throw new Error('会长 Agent 不存在');
  const context = buildConvectionChairMessages(session, chair);
  const published = publicSummaryInput(session.publicMessages);
  const plan = await compactMessages({ dataDir, area: 'convection', model: chair.model,
    kind: 'meeting', chairModel: chair.model, prompt: chair.compactionPrompt, recentHumanTurns: 3,
    protectedPrefixCount: 0, scopeKey: `convection:${session.id}:public`,
    summaryContext: { messages: context.slice(0, 1) },
    messages: published.messages, mode: 'full', reason: 'manual', signal,
    onNotice: async notice => {
      session.compactionNotice = notice;
      await saveSession(dataDir, session);
    },
  });
  if (!plan) throw new Error('没有可压缩的会议记录');
  return { summary: plan.summary, retained: retainedConvectionRecords(published.records, plan) };
}
