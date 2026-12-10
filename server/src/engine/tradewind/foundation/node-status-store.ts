/**
 * node-status-store.ts —— 节点运行时状态追踪（进程级单例）
 *
 * 用途：前端实时可视化"节点在干什么"
 *
 * 两个独立维度：
 * - busy：节点 runner 正在处理一条消息（LLM/工具/ReAct 循环中）
 *         由 NodeRunner.isBusy() 直接返回，本 store 不存
 * - envelope-pending：节点正在处理上游信封但还没 sendHandoff 完成
 *         由 executor 调 markEnvelopePending/markEnvelopeDone 维护
 *
 * 生命周期：execution 结束由 orchestrator.stop() 清理
 */

import { handoffContentPreview } from './handoff-preview.js';
import type { Envelope } from './types/index.js';

/** executionId → 处于"信封工作中"的节点集合 */
const envelopePending = new Map<string, Set<string>>();

const STRICT_ENVELOPE_BATCH_LIMIT = 8;

type StrictEnvelope = Pick<Envelope, 'source' | 'content' | 'timestamp'> & Partial<Pick<Envelope, 'portIndex'>>;
interface StrictEnvelopePreview extends StrictEnvelope { truncated?: true }
interface StrictEnvelopeBatch { items: StrictEnvelopePreview[]; total: number }
export interface StrictEnvelopeStatus { current?: StrictEnvelopeBatch; previous?: StrictEnvelopeBatch }

const strictEnvelopes = new Map<string, Map<string, StrictEnvelopeStatus>>();

export function markEnvelopePending(executionId: string, nodeId: string): void {
  let set = envelopePending.get(executionId);
  if (!set) {
    set = new Set();
    envelopePending.set(executionId, set);
  }
  set.add(nodeId);
}

export function markEnvelopeDone(executionId: string, nodeId: string): void {
  envelopePending.get(executionId)?.delete(nodeId);
  finishStrictEnvelopeBatch(executionId, nodeId);
}

export function getEnvelopePending(executionId: string): Set<string> {
  return envelopePending.get(executionId) ?? new Set();
}

export function recordStrictEnvelopeBatch(executionId: string, nodeId: string,
  envelopes: readonly StrictEnvelope[], direction: 'received' | 'sent',
): void {
  if (!envelopes.length) return;
  let nodes = strictEnvelopes.get(executionId);
  if (!nodes) {
    nodes = new Map();
    strictEnvelopes.set(executionId, nodes);
  }
  const batch = { total: envelopes.length,
    items: envelopes.slice(0, STRICT_ENVELOPE_BATCH_LIMIT).map(({ source, content, timestamp, portIndex }) => ({
      source, timestamp, ...handoffContentPreview(content), ...(portIndex === undefined ? {} : { portIndex }),
    })) };
  if (direction === 'sent') nodes.set(nodeId, { previous: batch });
  else {
    const state = nodes.get(nodeId);
    const previous = state?.current ?? state?.previous;
    nodes.set(nodeId, { current: batch, ...(previous ? { previous } : {}) });
  }
}

export function finishStrictEnvelopeBatch(executionId: string, nodeId: string): void {
  const nodes = strictEnvelopes.get(executionId);
  const current = nodes?.get(nodeId)?.current;
  if (current) nodes?.set(nodeId, { previous: current });
}

export function getStrictEnvelopeStatuses(executionId: string): Record<string, StrictEnvelopeStatus> | undefined {
  const nodes = strictEnvelopes.get(executionId);
  if (nodes?.size) return Object.fromEntries(nodes);
}

export function clearExecution(executionId: string): void {
  envelopePending.delete(executionId);
  strictEnvelopes.delete(executionId);
}
