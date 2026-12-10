import { useEffect, useRef, useState } from 'react';
import type { WorkflowStoreActions, WorkflowStoreState } from '../hooks/useWorkflowStore';
import type { WorkflowSummary } from '../workflow-client';
import { readPersistedWorkflow, rememberPersistedWorkflow } from '../workflow-recovery';
import { selectWorkspaceWorkflow } from './workspace-catalog';
import type { WorkspaceTab, WorkflowType } from './workspace-types';

type Store = WorkflowStoreState & WorkflowStoreActions;
export type PresentWorkspace = (commit: () => void, samePanel?: boolean) => Promise<void>;

/** Navigation owns view selection; the store still owns drafts, revisions and saving. */
export function useWorkspaceNavigation(store: Store, items: WorkflowSummary[], savedAt: number | null,
  present: PresentWorkspace, active: boolean) {
  const [landing, setLanding] = useState<'overview' | 'workflow'>('overview');
  const [wasActive, setWasActive] = useState(active);
  const [switching, setSwitching] = useState(false);
  if (wasActive !== active) {
    setWasActive(active);
    setLanding('overview');
    setSwitching(false);
  }
  const [selectedType, setSelectedType] = useState<WorkflowType>(store.orchestration);
  const [tabs, setTabs] = useState<Record<string, WorkspaceTab>>({});
  const [failure, setFailure] = useState<{ workflowId: string; savedAt?: number | null; message: string } | null>(null);
  const storeRef = useRef(store);
  storeRef.current = store;
  const savedAtRef = useRef(savedAt);
  savedAtRef.current = savedAt;
  const intent = useRef(0);
  const activeRef = useRef(active);
  activeRef.current = active;
  useEffect(() => {
    if (!active) {
      intent.current++;
      storeRef.current.cancelLoad();
    }
  }, [active]);
  const remembered = useRef<Partial<Record<WorkflowType, string>>>({});
  useEffect(() => {
    setSelectedType(store.orchestration);
    remembered.current[store.orchestration] = store.workflowId;
  }, [store.workflowId, store.orchestration]);

  const navigate = async (apply: (isCurrent: () => boolean) => Promise<void> | void) => {
    const request = ++intent.current;
    const source = storeRef.current;
    source.cancelLoad();
    setSwitching(true);
    let prepared = false;
    try {
      await source.prepareSwitch();
      prepared = true;
      const isCurrent = () => request === intent.current && activeRef.current;
      if (!isCurrent() || source.workflowId !== storeRef.current.workflowId) return;
      await apply(isCurrent);
      if (request === intent.current) setFailure(null);
    } catch (cause) {
      if (request === intent.current && source.workflowId === storeRef.current.workflowId) setFailure({
        workflowId: source.workflowId, ...(!prepared ? { savedAt: savedAtRef.current } : {}),
        message: cause instanceof Error ? cause.message : String(cause),
      });
    } finally {
      if (request === intent.current) setSwitching(false);
    }
  };
  const showWorkflow = (id: string, type: WorkflowType) => {
    setLanding('workflow');
    setSelectedType(type);
    remembered.current[type] = id;
    rememberPersistedWorkflow(localStorage, id);
  };
  const loadSelection = (id: string, isCurrent: () => boolean, onShown?: () => void) => storeRef.current.load(id,
    (commit, type) => present(() => {
      if (isCurrent() && commit()) {
        showWorkflow(id, type);
        onShown?.();
      }
    }));
  const setTab = (workflowId: string, value: WorkspaceTab) => {
    setTabs(previous => previous[workflowId] === value ? previous : { ...previous, [workflowId]: value });
  };
  const selectWorkflow = (id: string, destination?: { tab: WorkspaceTab; onShown?: () => void }) => navigate(async isCurrent => {
    const source = storeRef.current;
    const onShown = () => {
      if (!destination) return;
      setTab(id, destination.tab);
      destination.onShown?.();
    };
    if (id === source.workflowId) {
      await present(() => {
        if (!isCurrent()) return;
        showWorkflow(id, source.orchestration);
        onShown();
      }, landing === 'workflow' && selectedType === source.orchestration && (!destination || destination.tab === tabs[id]));
    } else {
      await loadSelection(id, isCurrent, onShown);
    }
  });
  const selectOverview = () => navigate(async isCurrent => {
    await present(() => { if (isCurrent()) setLanding('overview'); }, landing === 'overview');
  });
  const selectType = (type: WorkflowType) => navigate(async isCurrent => {
    if (landing === 'overview') {
      if (isCurrent()) setSelectedType(type);
      return;
    }
    if (storeRef.current.orchestration === type) {
      await present(() => { if (isCurrent()) setSelectedType(type); }, selectedType === type);
      return;
    }
    const id = selectWorkspaceWorkflow(items, type, remembered.current[type] ?? readPersistedWorkflow(localStorage) ?? undefined);
    if (id) {
      await loadSelection(id, isCurrent);
    } else {
      await present(() => { if (isCurrent()) setSelectedType(type); }, selectedType === type);
    }
  });
  const createWorkflow = (type: WorkflowType, name: string) => navigate(async isCurrent => {
    await present(() => {
      if (!isCurrent()) return;
      storeRef.current.loadGraph({ orchestration: type, nodes: [], edges: [] }, `wf-${crypto.randomUUID()}`, name);
      setSelectedType(type);
      setLanding('workflow');
    });
  });
  const tab = tabs[store.workflowId] ?? 'design';
  const error = failure?.workflowId === store.workflowId
    && (failure.savedAt === undefined || failure.savedAt === savedAt) ? failure.message : null;
  const selectTab = (value: WorkspaceTab, workflowId = store.workflowId) => {
    const update = () => setTab(workflowId, value);
    if (workflowId !== storeRef.current.workflowId) { update(); return; }
    void present(update, value === tab);
  };
  const overview = landing === 'overview' || store.workflowId === 'untitled';
  return { selectedType, tab, selectTab, selectWorkflow, selectType, selectOverview, createWorkflow, switching: active && switching, error,
    overview, visible: !overview && selectedType === store.orchestration };
}
