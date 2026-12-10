import type { WorkflowNode } from '../../types';
import type { ExecutionPhase } from '../hooks/execution-phase';
import type { WorkflowNodeStatus } from '../hooks/useWorkflowNodeStatus';

export interface RuntimeNodeIdentity { workflowId: string; executionId: string }
export interface RuntimeNodeAction {
  eventName: 'tw-open-chat' | 'tw-open-meeting' | 'tw-open-gate';
  detail: RuntimeNodeIdentity & { nodeId: string; label: string; envelopeContent?: string };
}

export function runtimeNodeAttention(nodeType: string, status: WorkflowNodeStatus | undefined, live: boolean, zh: boolean) {
  if (nodeType === 'agent') return;
  if (live && status?.humanGate?.waiting) return { label: zh ? '待放行' : 'Awaiting review', tone: 'waiting' };
  if (live && status && 'paused' in status && status.paused === true) return { label: zh ? '已暂停' : 'Paused', tone: 'waiting' };
  if (status?.terminalOutcome === 'error' && !status.busy) {
    return { label: zh ? '执行失败' : 'Failed', tone: 'error' };
  }
}

export function runtimeNodeSummary(node: WorkflowNode, status: WorkflowNodeStatus | undefined,
  live: boolean, holdingEnvelope: boolean, zh: boolean) {
  if (node.type === 'note') return { label: zh ? '编排提示' : 'Workflow note', tone: 'idle' };
  if (status?.humanGate?.waiting && live) return { label: zh ? '等待人工审阅' : 'Awaiting review', tone: 'waiting' };
  if (status?.busy && live) {
    return { label: busyNodeLabel(status, holdingEnvelope, zh), tone: 'busy' };
  }
  if (status?.paused && live) return { label: zh ? '处理已暂停' : 'Processing paused', tone: 'waiting' };
  if (holdingEnvelope && live) return { label: zh ? '持有信封' : 'Holding the envelope', tone: 'waiting' };
  if (status?.terminalOutcome === 'completed') return { label: zh ? '本轮已完成' : 'Round completed', tone: 'complete' };
  if (status?.terminalOutcome === 'stopped') return { label: zh ? '本轮已停止' : 'Round stopped', tone: 'idle' };
  if (status?.terminalOutcome === 'error') return { label: zh ? '本轮执行失败' : 'Round failed', tone: 'error' };
  return { label: live ? (zh ? '等待任务' : 'Waiting for work') : (zh ? '已归档' : 'Archived'), tone: 'idle' };
}

function busyNodeLabel(status: WorkflowNodeStatus, holdingEnvelope: boolean, zh: boolean): string {
  switch (status.activity?.kind) {
    case 'reasoning': return zh ? '正在思考' : 'Thinking';
    case 'writing': return zh ? '正在生成回复' : 'Writing a response';
    case 'tool':
      return status.activity.tool === 'run_command'
        ? (zh ? '等待命令返回' : 'Waiting for the command response')
        : (zh ? '等待工具返回' : 'Waiting for the tool response');
    case 'tool-returned': return zh ? '已收到工具回执' : 'Tool response received';
  }
  if (status.roundSource === 'human') return zh ? '正在回复会话' : 'Replying to the conversation';
  if (status.roundSource === 'contact') return zh ? '正在响应协作' : 'Responding to a collaborator';
  if (holdingEnvelope || status.roundSource === 'envelope') return zh ? '正在处理信封' : 'Processing the envelope';
  return zh ? '正在执行' : 'Working';
}

/** A completed run remains readable; only review actions require an active run. */
export function runtimeNodeAction(node: WorkflowNode, identity: RuntimeNodeIdentity,
  live: boolean, status?: WorkflowNodeStatus,
): RuntimeNodeAction | undefined {
  if (!identity.workflowId || !identity.executionId) return;
  const detail = { ...identity, nodeId: node.id, label: node.label };
  if (node.type === 'agent') return { eventName: 'tw-open-chat', detail };
  if (node.type === 'meeting') return { eventName: 'tw-open-meeting', detail };
  if (node.type === 'human-gate' && live && status?.humanGate?.waiting) {
    return { eventName: 'tw-open-gate', detail: { ...detail, envelopeContent: status.humanGate.envelopeContent } };
  }
}

export function completionFeedbackRemaining(status: WorkflowNodeStatus | undefined, now: number): number {
  if (status?.terminalOutcome !== 'completed' || !Number.isFinite(status.completedAt)) return 0;
  return Math.min(15_000, Math.max(0, status.completedAt! + 15_000 - now));
}

export function runtimeNodeClasses(nodeType: string, selected: boolean, status: WorkflowNodeStatus | undefined,
  showCompletion: boolean, phase?: ExecutionPhase,
): string {
  const terminal = !status?.busy && status?.terminalOutcome;
  return ['tw-node', `tw-node--${nodeType === 'human-gate' ? 'gate' : nodeType}`,
    selected && 'tw-node--selected', status?.busy && 'tw-node--busy',
    status?.envelopePending && 'tw-node--envelope',
    status?.humanGate?.waiting && 'tw-node--gate-waiting',
    terminal === 'completed' && showCompletion && 'tw-node--just-done',
    terminal === 'stopped' && 'tw-node--stopped', terminal === 'error' && 'tw-node--failed',
    nodeType === 'output' && phase === 'completed' && 'tw-node--output-complete',
    nodeType === 'output' && ['stopped', 'failed', 'interrupted'].includes(phase ?? '') && 'tw-node--output-missed',
  ].filter(Boolean).join(' ');
}
