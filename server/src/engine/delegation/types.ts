export interface SessionDelegationOwner {
  readonly agentId: string;
  readonly sessionId: string;
}

export interface FeatureDelegationOwner {
  readonly feature: string;
  readonly actor: { readonly type: 'human' | 'agent' | 'system'; readonly id: string };
  readonly scopeId: string;
}

/** The participant whose scope controls the delegation and receives actionable reports. */
export type DelegationOwner = SessionDelegationOwner | FeatureDelegationOwner;

export function isSessionDelegationOwner(owner: DelegationOwner): owner is SessionDelegationOwner {
  return 'agentId' in owner;
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

const featureId = /^[a-z][a-z0-9_-]{0,63}$/;
const scopeIdentifier = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/;

export function isDelegationOwner(value: unknown): value is DelegationOwner {
  if (!isObject(value)) return false;
  if ('agentId' in value || 'sessionId' in value) {
    return isIdentifier(value.agentId) && isIdentifier(value.sessionId)
      && value.actor === undefined && value.scopeId === undefined;
  }
  const { feature, actor, scopeId } = value;
  return typeof feature === 'string' && featureId.test(feature)
    && typeof scopeId === 'string' && scopeIdentifier.test(scopeId)
    && isObject(actor) && typeof actor.id === 'string' && scopeIdentifier.test(actor.id)
    && (actor.type === 'human' || actor.type === 'agent' || actor.type === 'system');
}

export const delegationStatuses = [
  'queued', 'running', 'waiting', 'question', 'delivery', 'failed', 'paused', 'completed',
] as const;
export type DelegationStatus = typeof delegationStatuses[number];

export const delegationReportKinds = ['information', 'question', 'delivery', 'failure'] as const;
export type DelegationReportKind = typeof delegationReportKinds[number];

export interface DelegationScope {
  readonly access?: 'inspect' | 'configure' | 'organize';
  readonly resourceId?: string;
  readonly actions?: readonly string[];
  readonly allowAdminister?: true;
}

export const delegationHandoffStatuses = ['reserved', 'running', 'completed', 'failed', 'unconfirmed'] as const;
export type DelegationHandoffStatus = typeof delegationHandoffStatuses[number];

export interface DelegationHandoffSource {
  readonly feature: string;
  readonly receiptId: string;
  readonly artifactId?: string;
  readonly revision: string;
}

export interface DelegationHandoffTarget {
  readonly feature: string;
  readonly resourceId: string;
}

export interface DelegationHandoffOperation {
  readonly operationId: string;
  readonly runId: string;
}

export interface DelegationHandoffInput {
  readonly handoffId: string;
  readonly source: DelegationHandoffSource;
  readonly target: DelegationHandoffTarget;
}

export interface DelegationHandoffFinish {
  readonly status: 'completed' | 'failed' | 'unconfirmed';
  readonly receiptId?: string;
  readonly message?: string;
  readonly startRejectionCode?: string;
}

export interface DelegationHandoff extends DelegationHandoffInput {
  readonly status: DelegationHandoffStatus;
  readonly operation?: DelegationHandoffOperation;
  readonly receiptId?: string;
  readonly message?: string;
  readonly startRejectionCode?: string;
  readonly revision: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

interface DelegationEntry {
  readonly id: string;
  readonly text: string;
  readonly generation: number;
  readonly revision: number;
  readonly createdAt: string;
}

export interface DelegationCommand extends DelegationEntry {
  readonly requestId?: string;
  readonly contextMode?: DelegationContextMode;
  readonly allowExecution?: true;
  readonly allowAdminister?: true;
}

export type DelegationContextMode = 'keep' | 'refresh' | 'clear';
export interface DelegationContextSummary {
  readonly summary: string;
  readonly nextStep?: string;
}
export interface DelegationModelFallback {
  readonly configuredModel: string;
  readonly callerModelKey: string;
}

export interface DelegationReport extends DelegationEntry {
  readonly kind: DelegationReportKind;
  readonly receiptIds: readonly string[];
  readonly wakeRevision?: number;
  readonly sender?: { readonly role: 'coordinator'; readonly agentId: string };
  readonly handoffId?: string;
  readonly sourceFeature?: string;
}

export interface DelegationEvent extends DelegationEntry {
  readonly kind: 'wake' | 'failure';
  readonly sourceId: string;
  readonly receiptIds: readonly string[];
}

export interface DelegationToolResult extends Omit<DelegationEntry, 'text'> {
  readonly tool: string;
  readonly summary: string;
}

export interface DelegationRecord extends DelegationScope {
  readonly id: string;
  readonly owner: DelegationOwner;
  /** The originator when it differs from the participant responsible for the delegation. */
  readonly initiator?: DelegationOwner;
  readonly feature: string;
  readonly objective: string;
  readonly selectedResourceId?: string;
  readonly resourceCreationPending?: true;
  readonly generation: number;
  readonly revision: number;
  readonly acknowledgedRevision: number;
  readonly status: DelegationStatus;
  readonly commands: readonly DelegationCommand[];
  readonly reports: readonly DelegationReport[];
  readonly events: readonly DelegationEvent[];
  readonly toolResults: readonly DelegationToolResult[];
  readonly callerModelKey?: string;
  readonly modelFallback?: DelegationModelFallback;
  readonly contextSummary?: DelegationContextSummary;
  readonly contextBaseRevision?: number;
  readonly handoffs: readonly DelegationHandoff[];
  readonly acceptance?: { readonly timestamp: string; readonly revision: number };
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface DelegationNotice {
  readonly record: DelegationRecord;
  readonly report?: DelegationReport;
  readonly wake: boolean;
}

export interface DelegationReportInput {
  readonly kind: DelegationReportKind;
  readonly text: string;
  readonly receiptIds?: readonly string[];
  readonly sender?: DelegationReport['sender'];
}

export interface DelegationTurn {
  readonly record: DelegationRecord;
  readonly generation: number;
  readonly signal: AbortSignal;
  guard(): Promise<void>;
  readCurrent(): Promise<DelegationRecord>;
  reserveResourceCreation(): Promise<void>;
  bindResource(resourceId: string, created?: true): Promise<void>;
  report(input: DelegationReportInput): Promise<void>;
  remember(input: { tool: string; summary: string }): Promise<number>;
  checkpoint(baseRevision: number, summary: DelegationContextSummary): Promise<void>;
  noteModelFallback(fallback: DelegationModelFallback, text: string): Promise<void>;
}

export interface DelegationOptions {
  readonly dataDir: string;
  run(turn: DelegationTurn): Promise<void>;
  resolveCallerModel?(owner: DelegationOwner): Promise<string | undefined>;
  /** Resolve new grants against the current resource and source while the record is locked. */
  expandActionGrants?(record: DelegationRecord, requested: Pick<DelegationInstruction,
    'allowExecution' | 'allowAdminister'>): Promise<readonly string[]>;
  onChange?(notice: DelegationNotice): void;
}

export interface DelegationCreateInput extends DelegationScope {
  readonly feature: string;
  readonly objective: string;
  readonly requestId?: string;
  /** A trusted scope resolved by the caller. Defaults to the owner. */
  readonly initiator?: DelegationOwner;
}

export interface DelegationInstruction {
  readonly text: string;
  readonly requestId?: string;
  readonly contextMode?: DelegationContextMode;
  readonly allowExecution?: boolean;
  readonly allowAdminister?: boolean;
}

export interface DelegationSignal {
  readonly text: string;
  readonly sourceId: string;
  readonly receiptIds?: readonly string[];
  readonly generation?: number;
}

export interface DelegationWaitInput {
  readonly afterRevision: number;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface DelegationWaitResult {
  readonly record: DelegationRecord;
  readonly wake: boolean;
  readonly timedOut: boolean;
}

export interface DelegationEngine {
  initialize(): Promise<void>;
  create(owner: DelegationOwner, input: DelegationCreateInput): Promise<DelegationRecord>;
  instruct(owner: DelegationOwner, id: string, input: DelegationInstruction): Promise<DelegationRecord>;
  inspect(owner: DelegationOwner, id: string): Promise<DelegationRecord>;
  list(owner: DelegationOwner): Promise<DelegationRecord[]>;
  /** Read-only projection input for the exact stored initiator or report recipient. */
  listObserved(observer: DelegationOwner): Promise<DelegationRecord[]>;
  listOpen(): Promise<DelegationRecord[]>;
  wait(owner: DelegationOwner, id: string, input: DelegationWaitInput): Promise<DelegationWaitResult>;
  subscribe(owner: DelegationOwner, listener: (notice: DelegationNotice) => void): () => void;
  /** Observe committed changes without receiving a wake or changing report delivery state. */
  subscribeObserved(observer: DelegationOwner, listener: (notice: DelegationNotice) => void): () => void;
  pause(owner: DelegationOwner, id: string): Promise<DelegationRecord>;
  resume(owner: DelegationOwner, id: string): Promise<DelegationRecord>;
  accept(owner: DelegationOwner, id: string): Promise<DelegationRecord>;
  /** The caller may start a target operation exactly once, and only after acquiring this claim. */
  claimHandoff(owner: DelegationOwner, id: string, input: DelegationHandoffInput,
    rejectedRevision?: number): Promise<{ handoff: DelegationHandoff; claimed: boolean }>;
  recordHandoffOperation(owner: DelegationOwner, id: string, handoffId: string, operation: DelegationHandoffOperation): Promise<DelegationHandoff>;
  finishHandoff(owner: DelegationOwner, id: string, handoffId: string, finish: DelegationHandoffFinish): Promise<DelegationHandoff>;
  reportHandoffWaiting(owner: DelegationOwner, id: string, handoffId: string, receiptId: string, text: string): Promise<void>;
  /** Advance delivery only after the responsible participant has durably captured the reports. */
  acknowledge(owner: DelegationOwner, id: string, revision: number): Promise<DelegationRecord>;
  /** Record verified downstream facts for this delegation and resume an eligible waiting turn. */
  wake(id: string, input: DelegationSignal): Promise<DelegationRecord>;
  /** Record verified downstream failure, preserving stale outcomes without changing the active turn. */
  fail(id: string, input: DelegationSignal): Promise<DelegationRecord>;
  dispose(): Promise<void>;
}
