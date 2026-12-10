import type { ContextMessage } from '../shared/types.js';
import type { TokenUsage } from '../shared/llm-bridge.js';
import type { ToolPreparationProgress } from '../shared/tool-progress.js';
import type { SandboxLevel } from '../shared/sandbox-prompt.js';
import type { ToolDef } from '../shared/tool-defs-loader.js';
import type { FrameworkErrorKind } from '../shared/framework-error.js';
import type { CompactionProgress } from '../shared/compaction/index.js';
import type { ConversationInputEvent } from './input-runtime.js';
import type { SessionToolExtension } from './session-tool-dispatcher.js';
import type { TeamHandoff } from './team/handoff.js';
import type { TeamActivityEvent } from './team/activity.js';
import type { LLMCaller } from '../shared/react/native-loop.js';
import type { ModelRequestUsageEvent } from '../shared/model-request-usage.js';
import type { ConversationReportHandoff } from './report-handoff.js';
import type { ModelImageInput } from '../shared/model-request/image-input.js';
import type { MonsoonImageOmission } from '../../shared/monsoon-attachments.js';
import type { AgentPromptProfile } from '../../shared/agent-prompt-profile.js';

export type ConversationImageInput = Omit<ModelImageInput, 'onOmission'> & { sourceMessageId?: string };

export type ConversationEvent =
  | { type: 'current-input'; estimate: import('../shared/model-request-usage.js').CurrentInputEstimate }
  | ModelRequestUsageEvent
  | TeamActivityEvent
  | ConversationInputEvent
  | CompactionProgress
  | { type: 'token'; content: string }
  | { type: 'reasoning'; content: string }
  | { type: 'heartbeat'; phase: 'llm-waiting' | 'tool-exec' | 'team-waiting' | 'delegation-waiting' | 'memory-recalling'; elapsed: number; members?: string[] }
  | ({ type: 'tool-progress' } & ToolPreparationProgress)
  | { type: 'tool-call'; tool: string; args: Record<string, unknown> }
  | { type: 'tool-result'; tool: string; result: string; ok: boolean; meta?: unknown;
      toolImages?: import('../shared/types.js').ToolImageRef[] }
  | { type: 'ask'; question: string; options?: string[] }
  | { type: 'answer'; content: string; rawContent: string;
      native?: boolean; nativeContext?: ContextMessage[] }
  | { type: 'usage'; usage: TokenUsage | null }
  | { type: 'error'; message: string; code?: string; kind?: FrameworkErrorKind }
  | { type: 'notice'; message: string }
  | ({ type: 'image-omission' } & MonsoonImageOmission)
  | { type: 'compaction-notice'; message: string }
  | { type: 'context-compacted'; revision: number; marker: {
      id: string; role: 'system'; content: string; timestamp: string;
      type: 'compact-marker'; contextExact: true; nativeContext: Array<
        Omit<ContextMessage, 'images'> & { images?: Array<{
          id: string; name: string;
          mimeType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'; size: number;
        }> }> } }
  | { type: 'done' };

export interface SessionRunnerOpts {
  memoryOrigin?: { source: string; sessionId: string };
  imageInput?: ConversationImageInput;
  reportHandoff?: (emit: (event: ConversationEvent) => void) => ConversationReportHandoff;
  collaborationRole?: 'monsoon';
  executionOwner?: import('../../services/execution-capability-registry.js').ExecutionCapabilityOwner;
  internalInbox?: (context: ContextMessage[], signal?: AbortSignal) => Promise<{ messages: string[]; placement?: 'before-human'; commit(): Promise<void> }>;
  toolMediaScope?: import('../shared/tool-media-access.js').ToolMediaScope;
  mainAgent?: boolean;
  promptProfile?: AgentPromptProfile;
  extension?: SessionToolExtension & { createHandoff?: (emit?: (event: TeamActivityEvent) => void) => TeamHandoff };
  memberTools?: string[];
  maxTurns?: number;
  checkpoint?: (messages: ContextMessage[]) => Promise<void>;
  /** Owner-supplied model boundary. Shared runners never import a feature's persistence. */
  llmTransform?: (llm: LLMCaller, emit: (event: ConversationEvent) => void,
    rebase: (next: ContextMessage[]) => void) => LLMCaller;
  dataDir: string;
  agentId: string;
  model: string;
  temperature: number;
  toolNames: string[];
  toolMode?: 'all' | 'selected';
  skillIds: string[];
  workspace: string;
  sandboxLevel: SandboxLevel;
  sessionId?: string;
  signal?: AbortSignal;
  interceptTool?: (tool: string, args: Record<string, string>) => string | null;
  native?: boolean;
  allowAsk?: boolean;
}
