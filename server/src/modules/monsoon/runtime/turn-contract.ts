import type { ContextMessage } from '../../../engine/shared/types.js';
import type { SandboxLevel } from '../../../services/execution-context.js';
import type { ToolPreparationProgress } from '../../../engine/shared/tool-progress.js';
import type { TokenUsage } from '../../../engine/shared/llm-bridge.js';
import type { FrameworkErrorKind } from '../../../engine/shared/framework-error.js';
import type { CompactionProgress } from '../../../engine/shared/compaction/index.js';
import type { MonsoonContextMarker } from '../application/context-port.js';
import type { ModelRequestUsageEvent } from '../../../engine/shared/model-request-usage.js';
import type { ModelImageInput } from '../../../engine/shared/model-request/image-input.js';
import type { MonsoonImageOmission } from '../../../shared/monsoon-attachments.js';
import type { AgentPromptProfile } from '../../../shared/agent-prompt-profile.js';

export interface MonsoonTurnSpec {
  imageInput?: Omit<ModelImageInput, 'onOmission'> & { sourceMessageId?: string };
  dataDir: string;
  agentId: string;
  sessionId: string;
  model: string;
  temperature: number;
  toolNames: string[];
  toolMode: 'all' | 'selected';
  skillIds: string[];
  workspace: string;
  sandboxLevel: SandboxLevel;
  native: boolean;
  promptProfile?: AgentPromptProfile;
}

export interface MonsoonInputReceipt {
  id: string;
  content: string;
  runId: string;
  sequence: number;
  receivedAt: string;
}

export interface MonsoonInputRuntime {
  owner: { agentId: string; sessionId: string; runId: string };
  submit(value: unknown): Promise<MonsoonInputReceipt>;
}

export type MonsoonInputEvent =
  | { type: 'input-ready'; runId: string }
  | { type: 'input-received'; receipt: MonsoonInputReceipt }
  | { type: 'input-context'; runId: string; checkpoint: {
    context: ContextMessage[]; includedIds: string[]; closed: boolean;
  } }
  | { type: 'input-closed'; runId: string; retained: MonsoonInputReceipt[] }
  | { type: 'input-skipped'; tool: string; reason: string; inputId?: string };

export interface MonsoonTeamActivityEvent {
  type: 'team-activity';
  id: string;
  stage: 'dispatched' | 'reported' | 'injected' | 'acknowledged' | 'reviewed';
  timestamp: string;
  memberId: string;
  memberName?: string;
  runId?: string;
  reportId?: string;
  outcome?: string;
  decision?: string;
  preview?: string;
}

export type MonsoonEvent = MonsoonInputEvent | CompactionProgress | MonsoonTeamActivityEvent | ModelRequestUsageEvent
  | { type: 'current-input'; estimate: import('../../../engine/shared/model-request-usage.js').CurrentInputEstimate }
  | { type: 'token'; content: string }
  | { type: 'reasoning'; content: string }
  | { type: 'notice'; message: string }
  | ({ type: 'image-omission' } & MonsoonImageOmission)
  | { type: 'compaction-notice'; message: string }
  | { type: 'context-compacted'; revision: number; marker: MonsoonContextMarker }
  | { type: 'heartbeat'; phase: 'llm-waiting' | 'tool-exec' | 'team-waiting' | 'delegation-waiting' | 'memory-recalling'; elapsed: number; members?: string[] }
  | ({ type: 'tool-progress' } & ToolPreparationProgress)
  | { type: 'tool-call'; tool: string; args: Record<string, unknown> }
  | { type: 'tool-result'; tool: string; result: string; ok: boolean; meta?: unknown;
      toolImages?: import('../../../engine/shared/types.js').ToolImageRef[] }
  | { type: 'delegate-start'; task: string; delegateId: string }
  | { type: 'delegate-token'; delegateId: string; content: string }
  | { type: 'delegate-tool-call'; delegateId: string; tool: string; args: Record<string, unknown> }
  | { type: 'delegate-tool-result'; delegateId: string; tool: string; result: string; ok: boolean; toolImages?: import('../../../engine/shared/types.js').ToolImageRef[] }
  | { type: 'delegate-done'; delegateId: string; summary: string; status: string }
  | { type: 'ask'; question: string; options?: string[] }
  | { type: 'reply-accepted'; waitingRunId: string; answer: string }
  | { type: 'answer'; content: string; rawContent: string; native?: boolean; nativeContext?: ContextMessage[] }
  | { type: 'usage'; usage: TokenUsage | null }
  | { type: 'error'; message: string; code?: string; kind?: FrameworkErrorKind }
  | { type: 'done'; status?: 'completed' | 'aborted' | 'waiting' };

export interface MonsoonTurn {
  getCurrentInput?(): Promise<import('../../../engine/shared/model-request-usage.js').CurrentInputEstimate> | undefined;
  isBusy(): boolean;
  isSuspended(): boolean;
  getAgentId(): string;
  getInputRuntime(): MonsoonInputRuntime | null;
  abort(): void;
  chat(prompt: string, messages: ContextMessage[], emit: MonsoonEventSink,
    runId?: string): Promise<{ content: string; rawContent: string }>;
  resume(answer: string, emit: MonsoonEventSink,
    runId?: string): Promise<{ content: string; rawContent: string }>;
}

/** For input checkpoints the runner awaits a journaled sink's append. */
export type MonsoonEventSink = (event: MonsoonEvent) => unknown;

export type MonsoonTurnOutcome = NonNullable<Extract<MonsoonEvent, { type: 'done' }>['status']>;
