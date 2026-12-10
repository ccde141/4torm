import { useRef, useState } from 'react';
import type { WorkflowViewportMemory } from '../canvas/WorkflowInitialViewport';
import { useWorkflowStore } from '../hooks/useWorkflowStore';
import { useExecution } from '../hooks/useExecution';
import { useWorkflowPageSync } from '../hooks/useWorkflowPageSync';
import { useWorkflowCatalog } from './useWorkflowCatalog';
import { useWorkspaceNavigation, type PresentWorkspace } from './useWorkspaceNavigation';
import { useWorkspaceCommands } from './useWorkspaceCommands';
import { useWorkflowRunView } from './useWorkflowRunView';
import { mergeWorkspaceCatalog } from './workspace-catalog';
import type { WorkflowRunItem } from './workspace-types';

export function useTradeWindWorkspace(present: PresentWorkspace, active: boolean) {
  const store = useWorkflowStore();
  const execution = useExecution(store.workflowId);
  const sync = useWorkflowPageSync(store);
  const catalog = useWorkflowCatalog(sync.listRefreshKey);
  const nav = useWorkspaceNavigation(store, catalog.items, sync.saveTime, present, active);
  const runView = useWorkflowRunView(store.workflowId, execution.executionId, execution.phase);
  const commands = useWorkspaceCommands(store, execution, nav, catalog.refresh, sync.setSaveError, runView.started);
  const viewports = useRef<WorkflowViewportMemory>(new Map());
  const [sidebarVisible, setSidebarVisible] = useState(true);
  const [profileVisible, setProfileVisible] = useState(false);
  const [runNode, setRunNode] = useState<{ workflowId: string; nodeId: string }>();
  const draft = { workflowId: store.workflowId, name: store.workflowName, nodeCount: store.nodes.length,
    revision: store.revisionState.revision, orchestration: store.orchestration };
  const items = mergeWorkspaceCatalog(catalog.items, draft, execution.probes);
  const runs: WorkflowRunItem[] = execution.probes.filter(item => !item.parentOperationId && item.status !== 'idle').map(item => ({
    workflowId: item.operationId, name: catalog.items.find(w => w.workflowId === item.operationId)?.name ?? item.title,
    status: item.status as WorkflowRunItem['status'], detail: item.waitingReason,
    workflowType: catalog.items.find(w => w.workflowId === item.operationId)?.orchestration ?? 'strict',
    needsAttention: items.find(workflow => workflow.workflowId === item.operationId)?.needsAttention,
  }));
  const selectedRunLive = execution.running && runView.executionId === execution.executionId;
  const openRun = (id: string, nodeId?: string) => nav.selectWorkflow(id, { tab: 'run', onShown: () => {
    runView.latest(id);
    setRunNode(nodeId ? { workflowId: id, nodeId } : undefined);
  } });
  const openRecord = (id: string, executionId: string) => nav.selectWorkflow(id, { tab: 'records', onShown: () => {
    runView.selectExecution(id, executionId);
    setRunNode(undefined);
  } });
  return { store, execution, sync, catalog, nav, commands, runView, items, runs, selectedRunLive, openRun, openRecord, viewports,
    runNodeId: runNode?.workflowId === store.workflowId ? runNode.nodeId : undefined,
    sidebarVisible, setSidebarVisible, profileVisible, setProfileVisible };
}

export type TradeWindWorkspace = ReturnType<typeof useTradeWindWorkspace>;
