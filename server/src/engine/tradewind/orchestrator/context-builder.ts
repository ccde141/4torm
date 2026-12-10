/**
 * Context 构造工厂 —— 为工作流节点构造 ExecutionContext
 *
 * 职责：
 * - 持有 orchestrator 的共享资源引用（EventBus, EnvelopeRouter, InputBuffer map）
 * - 按 nodeId 构造对应的 context 实例
 * - context 方法内部委托给 orchestrator 子模块
 */

import type {
  BaseContext,
  NodeState,
  Envelope,
  EnvelopeHeader,
  WorkflowNode,
  WorkflowMode,
} from '../foundation/types';
import { BUILTIN_EVENT_IDS } from '../foundation/types';
import type { InputBuffer } from '../foundation/input-buffer';
import type { EnvelopeRouter } from '../foundation/envelope-router';
import type { EventBus } from '../foundation/event-bus';
import type { HandoffRuntime } from './handoff-runtime.js';
import type { HandoffSelection } from '../foundation/handoff-target.js';
import { finishStrictEnvelopeBatch, recordStrictEnvelopeBatch } from '../foundation/node-status-store.js';
import { handoffContentPreview } from '../foundation/handoff-preview.js';

export interface ContextBuilderDeps {
  executionId: string;
  workflowId: string;
  runDir: string;
  dataDir: string;
  mode: WorkflowMode;
  nodes: Map<string, WorkflowNode>;
  inputBuffers: Map<string, InputBuffer>;
  router: EnvelopeRouter;
  eventBus: EventBus;
  signal: AbortSignal;
  handoff?: HandoffRuntime;
  onStateChange?: (nodeId: string, state: NodeState) => void;
  onToken?: (nodeId: string, chunk: string) => void;
}

export class ContextBuilder {
  private readonly deps: ContextBuilderDeps;

  constructor(deps: ContextBuilderDeps) {
    this.deps = deps;
  }

  /** 构建 nodeId → agentId 映射（仅 type=agent 的节点） */
  private buildNodeAgentMap(): Record<string, string> {
    const map: Record<string, string> = {};
    for (const [id, n] of this.deps.nodes) {
      if (n.type === 'agent' && typeof n.config.agentId === 'string') {
        map[id] = n.config.agentId;
      }
    }
    return Object.freeze(map);
  }

  /** 构建 nodeId → label 映射（所有节点） */
  private buildNodeLabelMap(): Record<string, string> {
    const map: Record<string, string> = {};
    for (const [id, n] of this.deps.nodes) {
      map[id] = n.label || id;
    }
    return Object.freeze(map);
  }

  /** 构建 nodeId → role 映射（仅 type=agent 的节点） */
  private buildNodeRoleMap(): Record<string, string> {
    const DEFAULT_ROLE = '补位协作者，可处理任意交办事务。专业事务请给予对应专业agent。';
    const map: Record<string, string> = {};
    for (const [id, n] of this.deps.nodes) {
      if (n.type === 'agent') {
        map[id] = (n.config.role as string) || DEFAULT_ROLE;
      }
    }
    return Object.freeze(map);
  }

  /** 构造节点基础 ExecutionContext */
  buildBase(nodeId: string): BaseContext {
    const { deps } = this;
    const node = deps.nodes.get(nodeId);
    if (!node) throw new Error(`Node not found: ${nodeId}`);

    const buffer = deps.inputBuffers.get(nodeId);
    const nodeAgentMap = this.buildNodeAgentMap();
    const nodeLabelMap = this.buildNodeLabelMap();
    const nodeRoleMap = this.buildNodeRoleMap();

    return {
      nodeId,
      nodeConfig: Object.freeze({ ...node.config }),
      executionId: deps.executionId,
      workflowId: deps.workflowId,
      runDir: deps.runDir,
      dataDir: deps.dataDir,
      mode: deps.mode,
      ...(deps.handoff ? { orchestration: 'handoff' as const, handoffRoutes: deps.handoff.routes(nodeId) } : {}),
      signal: deps.signal,
      nodeAgentMap,
      nodeLabelMap,
      nodeRoleMap,

      waitForInputs(): Promise<Envelope[]> {
        if (deps.handoff) return deps.handoff.wait(nodeId);
        if (!buffer) return Promise.resolve([]);
        return buffer.waitReady().then(envelopes => {
          if (deps.signal.aborted || !envelopes.length) return envelopes;
          recordStrictEnvelopeBatch(deps.executionId, nodeId, envelopes, 'received');
          const receivedAt = new Date().toISOString();
          for (const { source, timestamp, portIndex, content } of envelopes) {
            // Strict execution keeps event logging best-effort and delivers the original batch.
            void deps.eventBus.emit({ timestamp: receivedAt, nodeId, eventTypeId: 'handoff-received',
              payload: { source, target: nodeId, sentAt: timestamp, receivedAt, portIndex,
                ...handoffContentPreview(content) } });
          }
          return envelopes;
        });
      },

      sendHandoff(content: string, eventTypeId: string, sourcePort?: number, header?: EnvelopeHeader,
        selection?: HandoffSelection): Promise<void> {
        if (deps.handoff) return deps.handoff.send(nodeId, content, eventTypeId, header, selection);
        const env = {
          source: nodeId,
          content,
          contentType: 'text/plain' as const,
          eventTypeId,
          timestamp: new Date().toISOString(),
          executionId: deps.executionId,
          ...(header ? { header } : {}),
        };
        const routed = deps.router.routeHandoff(env, sourcePort);
        if (node.type === 'entry' && routed && !deps.signal.aborted) {
          recordStrictEnvelopeBatch(deps.executionId, nodeId, [env], 'sent');
        }
        deps.eventBus.emit({
          timestamp: new Date().toISOString(),
          nodeId,
          eventTypeId: BUILTIN_EVENT_IDS.HANDOFF,
          payload: { target: eventTypeId, sourcePort },
        });
        return Promise.resolve();
      },

      setState(state: NodeState): void {
        deps.onStateChange?.(nodeId, state);
      },

      async emit(eventTypeId: string, payload?: unknown) {
        if (!deps.handoff && eventTypeId === BUILTIN_EVENT_IDS.WORK_DONE) {
          finishStrictEnvelopeBatch(deps.executionId, nodeId);
        }
        if (deps.handoff && eventTypeId === 'agent-round-started' && payload && typeof payload === 'object'
          && 'source' in payload && (payload.source === 'human' || payload.source === 'contact')) {
          // The envelope checkpoint does not contain independent node chat or contact context.
          await deps.handoff.markIndependentRound(nodeId);
        }
        return deps.eventBus.emit({
          timestamp: new Date().toISOString(),
          nodeId,
          eventTypeId,
          payload,
        });
      },

      pushToken(chunk: string): void {
        deps.onToken?.(nodeId, chunk);
      },
    };
  }
}
