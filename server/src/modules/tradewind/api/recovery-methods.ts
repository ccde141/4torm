import type { ModuleMethodHandler, ModuleMethodManifest } from '../../../engine/collaboration/contracts.js';
import { frameworkError } from '../../../engine/shared/framework-error.js';
import type { RunIdentity } from '../application/history-port.js';
import type { TradewindContinueInput, TradewindRecoveryPort } from '../application/recovery-port.js';

const identityPattern = '^[a-zA-Z0-9][a-zA-Z0-9._-]{0,159}$';
const identity = new RegExp(identityPattern);
const identityProperties = {
  workflowId: { type: 'string', pattern: identityPattern },
  executionId: { type: 'string', pattern: identityPattern },
};

export function tradewindRecoveryManifests(): ModuleMethodManifest[] {
  return [{
    id: 'readWorkflowRunRecovery', kind: 'query', permission: 'observe', audiences: ['human', 'agent', 'internal'],
    agentTool: { name: 'read_workflow_run_recovery', description: '按工作流与原执行标识读取异常恢复检查点。仅 canResume 为 true 时可携带 revision 尝试继续；blockReason 说明不可恢复的原因。' },
    inputSchema: inputSchema(false), output: { mode: 'inline' },
  }, {
    id: 'continueWorkflowRun', kind: 'command', permission: 'administer', audiences: ['human', 'agent', 'internal'],
    agentTool: { name: 'continue_workflow_run', description: '使用 read_workflow_run_recovery 查得的 expectedCheckpointRevision 继续同一次运行。accepted 表示已受理；按返回的运行句柄查询是否在等待或已完成。' },
    inputSchema: inputSchema(true), output: { mode: 'operation' },
  }];
}

export function tradewindRecoveryHandlers(recovery: TradewindRecoveryPort): Record<string, ModuleMethodHandler> {
  return {
    readWorkflowRunRecovery: { parse: input => parse(input, false), async invoke(_context, input) {
      const fact = await recovery.read(input as RunIdentity);
      return { state: fact.state, canResume: fact.canResume,
        ...(fact.state === 'unavailable' ? {} : { revision: fact.revision, nodeId: fact.nodeId }),
        ...(fact.state === 'queued' && fact.blockReason ? { blockReason: fact.blockReason } : {}) };
    } },
    continueWorkflowRun: { parse: input => parse(input, true), async invoke(context, input) {
      const requested = input as TradewindContinueInput;
      const run = await recovery.resume(requested);
      if (run.workflowId !== requested.workflowId || run.executionId !== requested.executionId) throw frameworkError({
        code: 'TRADEWIND_RECOVERY_IDENTITY_CHANGED', kind: 'conflict', message: '继续原运行未取得对应执行标识',
        source: 'tradewind.recovery', retryable: false,
      });
      const identity = { operationId: run.workflowId, runId: run.executionId };
      return context.audience === 'agent'
        ? { ...identity, workflowId: run.workflowId, workflowName: run.workflowName,
          executionId: run.executionId, status: 'accepted' }
        : { ...identity, ...run };
    } },
  };
}

function inputSchema(withRevision: boolean) {
  return {
    type: 'object', additionalProperties: false,
    properties: { ...identityProperties,
      ...(withRevision ? { expectedCheckpointRevision: { type: 'integer', minimum: 1 } } : {}) },
    required: ['workflowId', 'executionId', ...(withRevision ? ['expectedCheckpointRevision'] : [])],
  };
}

function parse(value: unknown, withRevision: boolean): RunIdentity | TradewindContinueInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const { workflowId, executionId, expectedCheckpointRevision } = value as Record<string, unknown>;
  if (!validId(workflowId) || !validId(executionId) || Object.keys(value).some(key =>
    key !== 'workflowId' && key !== 'executionId' && (!withRevision || key !== 'expectedCheckpointRevision'))) throw invalid();
  if (!withRevision) return { workflowId, executionId };
  if (typeof expectedCheckpointRevision !== 'number'
    || !Number.isSafeInteger(expectedCheckpointRevision) || expectedCheckpointRevision < 1) throw invalid();
  return { workflowId, executionId, expectedCheckpointRevision };
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && identity.test(value);
}

function invalid() {
  return frameworkError({ code: 'TRADEWIND_RECOVERY_INPUT_INVALID', kind: 'validation',
    message: '需要明确的工作流、原运行标识与有效的检查点版本', source: 'tradewind.recovery', retryable: false });
}
