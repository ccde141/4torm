import { createContext, useCallback, useContext, useEffect, useRef, useSyncExternalStore } from 'react';
import { inspectOperation, type CollaborationProbeItem } from '../../../api/collaboration';
import { ClientFrameworkError } from '../../../api/error-contract';

type DraftSurface = 'node' | 'public' | 'chair';
export interface DraftExecution { workflowId: string; executionId: string }
interface DraftIdentity extends DraftExecution { nodeId: string; surface: DraftSurface }
export interface ComposerDraft extends DraftIdentity { text: string }
type DraftSendOutcome = 'accepted' | 'rejected' | 'unknown';

type DraftEntry = { draft: ComposerDraft; sending?: ComposerDraft; unconfirmed?: true }
  | { draft?: undefined; sending: ComposerDraft; unconfirmed?: never };

const rejectedBeforeDelivery = new Set([
  'COLLABORATION_CALL_INVALID', 'TRADEWIND_EXECUTION_NOT_RUNNING', 'TRADEWIND_EXECUTION_CHANGED',
  'TRADEWIND_NODE_NOT_ACTIVE', 'TRADEWIND_NODE_BUSY', 'TRADEWIND_MEETING_NOT_ACTIVE',
  'TRADEWIND_MEETING_NOT_EDITABLE', 'TRADEWIND_MEETING_ROUND_ACTIVE', 'TRADEWIND_CHAIR_BUSY',
  'TRADEWIND_CHAIR_NOT_AVAILABLE', 'TRADEWIND_COMPACTION_CANCELLED',
]);

export function draftSendOutcome(surface: DraftSurface, cause: unknown): DraftSendOutcome {
  const code = cause instanceof ClientFrameworkError ? cause.code : undefined;
  // The public round archives its admitted human message before returning this cancellation.
  if (surface === 'public' && code === 'TRADEWIND_MEETING_ROUND_CANCELLED') return 'accepted';
  return code && rejectedBeforeDelivery.has(code) ? 'rejected' : 'unknown';
}

export const composerDraftKey = (workflowId: string, executionId: string, nodeId: string, surface: DraftSurface) =>
  JSON.stringify([workflowId, executionId, nodeId, surface]);
const executionKey = (workflowId: string, executionId: string) => JSON.stringify([workflowId, executionId]);

export function terminalDraftExecution(fact: CollaborationProbeItem): DraftExecution | undefined {
  if (!fact.runId || fact.parentOperationId || fact.phase === 'checkpoint-recovery') return;
  if (fact.status === 'completed' || fact.status === 'aborted' || fact.status === 'failed' || fact.status === 'crashed') {
    return { workflowId: fact.operationId, executionId: fact.runId };
  }
}

export function createComposerDraftStore() {
  const entries = new Map<string, DraftEntry>();
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach(listener => listener());
  const read = (key: string) => {
    const draft = entries.get(key)?.draft;
    return draft?.text ? draft : undefined;
  };
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    read,
    sendState(key: string) {
      const entry = entries.get(key);
      return entry?.sending ? 'sending' as const : entry?.unconfirmed ? 'unknown' as const : undefined;
    },
    write(draft: ComposerDraft) {
      const key = composerDraftKey(draft.workflowId, draft.executionId, draft.nodeId, draft.surface);
      if ((read(key)?.text ?? '') === draft.text) return;
      const entry = entries.get(key);
      if (draft.text || entry?.sending) entries.set(key, { ...entry, draft });
      else entries.delete(key);
      notify();
    },
    beginSend(draft: ComposerDraft | undefined) {
      if (!draft) return false;
      const key = composerDraftKey(draft.workflowId, draft.executionId, draft.nodeId, draft.surface);
      if (entries.get(key)?.sending || read(key) !== draft) return false;
      entries.set(key, { sending: draft });
      notify();
      return true;
    },
    finishSend(draft: ComposerDraft | undefined, outcome: DraftSendOutcome) {
      if (!draft) return;
      const key = composerDraftKey(draft.workflowId, draft.executionId, draft.nodeId, draft.surface);
      const entry = entries.get(key);
      if (entry?.sending !== draft) return;
      const next = entry.draft ?? (outcome === 'accepted' ? undefined : { ...draft });
      if (next?.text) entries.set(key, { draft: next, ...(outcome === 'unknown' && { unconfirmed: true }) });
      else entries.delete(key);
      notify();
    },
    hasDraft(workflowId: string, executionId?: string, nodeId?: string) {
      for (const { draft } of entries.values()) {
        if (draft?.workflowId === workflowId && (!executionId || draft.executionId === executionId)
          && (!nodeId || draft.nodeId === nodeId) && draft.text.trim()) return true;
      }
      return false;
    },
    executions() {
      const executions = new Map<string, DraftExecution>();
      for (const entry of entries.values()) {
        const { workflowId, executionId } = entry.draft ?? entry.sending;
        executions.set(executionKey(workflowId, executionId), { workflowId, executionId });
      }
      return executions;
    },
    clearExecution({ workflowId, executionId }: DraftExecution) {
      let changed = false;
      for (const [key, entry] of entries) {
        const draft = entry.draft ?? entry.sending;
        if (draft.workflowId === workflowId && draft.executionId === executionId) {
          entries.delete(key);
          changed = true;
        }
      }
      if (changed) notify();
    },
  };
}

export const ComposerDraftContext = createContext<ReturnType<typeof createComposerDraftStore> | null>(null);
const emptySubscription = () => () => {};

export function useComposerDraft(workflowId: string | null | undefined, executionId: string | null | undefined,
  nodeId: string, surface: DraftSurface) {
  const store = useContext(ComposerDraftContext);
  const key = workflowId && executionId ? composerDraftKey(workflowId, executionId, nodeId, surface) : undefined;
  const read = () => key ? store?.read(key) : undefined;
  const draft = useSyncExternalStore(store?.subscribe ?? emptySubscription, read, read);
  const readSendState = () => key ? store?.sendState(key) : undefined;
  const sendState = useSyncExternalStore(store?.subscribe ?? emptySubscription, readSendState, readSendState);
  const setDraft = useCallback((text: string) => {
    if (workflowId && executionId) store?.write({ workflowId, executionId, nodeId, surface, text });
  }, [store, workflowId, executionId, nodeId, surface]);
  return [draft, setDraft, store?.beginSend, store?.finishSend, sendState] as const;
}

export function useComposerDraftPresence(workflowId: string, executionId?: string, nodeId?: string) {
  const store = useContext(ComposerDraftContext);
  const read = () => Boolean(store?.hasDraft(workflowId, executionId, nodeId));
  return useSyncExternalStore(store?.subscribe ?? emptySubscription, read, read);
}

export function useDiscardFinishedComposerDrafts(
  store: ReturnType<typeof createComposerDraftStore>, probes: readonly CollaborationProbeItem[],
) {
  const currentProbes = useRef(probes);
  currentProbes.current = probes;
  const inspectedAt = useRef(new Map<string, number>());

  useEffect(() => {
    const executions = store.executions();
    for (const key of inspectedAt.current.keys()) {
      if (!executions.has(key)) inspectedAt.current.delete(key);
    }
    const now = Date.now();
    for (const [key, identity] of executions) {
      const fact = findExecution(probes, identity);
      if (fact) {
        const ended = terminalDraftExecution(fact);
        if (ended) store.clearExecution(ended);
        continue;
      }
      // The overview can advance to a later lap or omit a run. Confirm the old run by its own identity.
      const lastInspectedAt = inspectedAt.current.get(key);
      if (lastInspectedAt !== undefined && now - lastInspectedAt < 10_000) continue;
      inspectedAt.current.set(key, now);
      void inspectOperation('tradewind', identity.workflowId, identity.executionId, AbortSignal.timeout(5_000)).then(result => {
        if (!matchesExecution(result, identity)) return;
        const ended = terminalDraftExecution(findExecution(currentProbes.current, identity) ?? result);
        if (ended) store.clearExecution(ended);
      }).catch(() => { /* A missing or unreachable record does not confirm termination. */ });
    }
  }, [probes, store]);
}

function findExecution(probes: readonly CollaborationProbeItem[], identity: DraftExecution) {
  return probes.find(fact => matchesExecution(fact, identity));
}

function matchesExecution(fact: CollaborationProbeItem, { workflowId, executionId }: DraftExecution) {
  return !fact.parentOperationId && fact.operationId === workflowId && fact.runId === executionId;
}
