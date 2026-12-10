import { useState, type RefObject } from 'react';
import { usePanelDissolve } from '../../../components/layout/usePanelDissolve';
import { Toolbar } from '../panels/Toolbar';
import { ProfilePanel } from '../panels/ProfilePanel';
import { WorkflowSidebar } from '../workspace/WorkflowSidebar';
import { WorkflowRunDock } from '../workspace/WorkflowRunDock';
import { WorkspaceTabs } from '../workspace/WorkspaceTabs';
import { WorkflowEditor } from '../workspace/WorkflowEditor';
import { WorkflowRuntimeView } from '../workspace/WorkflowRuntimeView';
import { WorkflowPanels } from '../workspace/useWorkflowPanels';
import { RecordsPanel } from '../workspace/records/RecordsPanel';
import { useTradeWindWorkspace, type TradeWindWorkspace } from '../workspace/useTradeWindWorkspace';
import { useLocale } from '../../../i18n/LocaleContext';
import { ValidationReport } from '../workspace/ValidationReport';
import { TradewindOverview } from '../overview/TradewindOverview';
import { ComposerDraftContext, createComposerDraftStore, useDiscardFinishedComposerDrafts } from '../workspace/composer-drafts';
import '../../../styles/components/tradewind.css';
import '../workspace/workspace.css';
import '../workspace/workspace-layout.css';
import '../workspace/workflow-content-motion.css';
import '../chat/node-conversation.css';
import '../meeting/meeting-panel-glass.css';
import '../chat/tradewind-message-motion.css';

const dissolve = {
  name: 'tradewind-panel',
  captions: 'h2, h3, [data-workspace-caption], .tw-node__label',
  navigation: '.tw-workspace-tabs button, .tw-workflow-sidebar__modes button, .tw-workflow-card__main, '
    + '.tw-workflow-sidebar__overview, .tw-workflow-sidebar__new, .tw-workspace-empty button, .tw-run-dock button, .tw-overview__route',
};

export default function TradeWindPage({ active = true }: { active?: boolean }) {
  const { panelRef, switchPanel } = usePanelDissolve<HTMLDivElement>(dissolve);
  const model = useTradeWindWorkspace(switchPanel, active);
  const { store, execution, sync, nav, commands, runView } = model;
  const [composerDrafts] = useState(createComposerDraftStore);
  useDiscardFinishedComposerDrafts(composerDrafts, execution.probes);
  return <ComposerDraftContext.Provider value={composerDrafts}><div className="tw-page tw-workspace-page">
    {!nav.overview && <WorkflowRunDock runs={model.runs} selectedId={store.workflowId} onSelect={model.openRun} />}
    <div className="tw-workspace-layout">
      <WorkflowSidebar visible={model.sidebarVisible} items={model.items}
        overview={nav.overview} onOverview={() => void nav.selectOverview()}
        selectedId={nav.visible ? store.workflowId : ''} selectedType={nav.selectedType} supportedTypes={['strict', 'handoff']}
        loading={model.catalog.loading} error={model.catalog.error}
        onSelect={id => void nav.selectWorkflow(id)} onTypeChange={type => void nav.selectType(type)}
        onCreate={type => void commands.create(type)} onDelete={commands.remove} onRefresh={() => void model.catalog.refresh()} />
      <main className="tw-workspace-main">
        {nav.overview ? (active && <TradewindOverview model={model} panelRef={panelRef} />)
          : nav.visible ? <WorkspaceContent model={model} panelRef={panelRef} /> : <EmptyMode model={model} panelRef={panelRef} />}
      </main>
    </div>
    {nav.visible && <WorkflowPanels key={`${store.workflowId}:${nav.tab === 'design' ? execution.executionId : runView.executionId}`} workflowId={store.workflowId}
      executionId={nav.tab === 'design' ? execution.executionId : runView.executionId}
      sealed={nav.tab === 'design' ? !execution.running : !model.selectedRunLive} />}
    <WorkspaceErrors model={model} />
    {(execution.error || sync.saveError) && <span className="sr-only" role="status">{execution.error || sync.saveError}</span>}
  </div></ComposerDraftContext.Provider>;
}

function WorkspaceContent({ model, panelRef }: { model: TradeWindWorkspace; panelRef: RefObject<HTMLDivElement | null> }) {
  const { store, execution, sync, commands, nav, runView } = model;
  return <>
    <Toolbar key={store.workflowId} workflowId={store.workflowId} workflowName={store.workflowName} orchestration={store.orchestration}
      activeWorkflowId={execution.workflowId} running={execution.running} phase={execution.phase} saveTime={sync.saveTime}
      saving={store.revisionState.saving} openingWorkspace={sync.openingWorkspace}
      onRun={mode => { runView.latest(); void commands.run(mode); }} onToggleProfiles={() => model.setProfileVisible(visible => !visible)}
      onStop={() => void execution.stop()} stopDisabled={!execution.executionId}
      onSave={() => void sync.handleSave()} onOpenWorkspace={() => void sync.handleOpenWorkspace()}
      onSetWorkflowName={store.setWorkflowName} sidebarVisible={model.sidebarVisible} profileVisible={model.profileVisible}
      onLoadList={() => model.setSidebarVisible(!model.sidebarVisible)} />
    <WorkspaceTabs value={nav.tab} onChange={tab => nav.selectTab(tab)} />
    <ValidationReport result={commands.validation} onLocate={(nodeId, edgeId) => {
      nav.selectTab('design');
      store.selectNode(nodeId ?? store.edges.find(edge => edge.id === edgeId)?.target ?? null);
    }} />
    <div key={`content:${store.workflowId}`} ref={panelRef} className={nav.tab === 'records'
      ? 'tw-workspace-content glass-chat-panel tw-records-surface' : 'tw-workspace-content'}>
      <div hidden={nav.tab !== 'design'} className="tw-workspace-design"><WorkflowEditor key={store.workflowId} model={model} /></div>
      {nav.tab === 'run' && <WorkflowRuntimeView key={`runtime:${store.workflowId}`} run={runView.run}
        loading={runView.loading} error={runView.error} live={model.selectedRunLive}
        viewports={model.viewports.current} phase={runView.executionId === execution.executionId ? execution.phase : undefined}
        handoff={runView.executionId === execution.executionId ? execution.handoff : undefined}
        strictEnvelopes={runView.executionId === execution.executionId ? execution.strictEnvelopes : undefined}
        nodes={runView.executionId === execution.executionId ? execution.nodes : {}} initialNodeId={model.runNodeId}
        onRecords={() => nav.selectTab('records')} onLatest={() => runView.latest()} />}
      {nav.tab === 'records' && <RecordsPanel key={`records:${store.workflowId}`} workflowId={store.workflowId} refreshKey={execution.phase}
        initialExecutionId={runView.executionId}
        onOpenRun={run => { runView.select(run); nav.selectTab('run'); }} />}
      <ProfilePanel key={`profiles:${store.workflowId}`} visible={model.profileVisible} workflowId={store.workflowId}
        workflowName={store.workflowName} onClose={() => model.setProfileVisible(false)} onRun={(mode, profile) => {
          model.setProfileVisible(false); runView.latest(); void commands.run(mode, profile);
        }} />
    </div>
  </>;
}

function EmptyMode({ model, panelRef }: { model: TradeWindWorkspace; panelRef: RefObject<HTMLDivElement | null> }) {
  const { locale } = useLocale();
  const hasWorkflows = model.items.some(item => item.workflowType === model.nav.selectedType);
  return <div className="tw-workspace-empty" ref={panelRef}><p>{hasWorkflows
    ? (locale === 'zh-CN' ? '选择一个工作流，或新建工作流' : 'Select a workflow or create a new one')
    : (locale === 'zh-CN' ? '这个模式还没有工作流' : 'No workflows in this mode')}</p>
    {hasWorkflows && !model.sidebarVisible && <button type="button" onClick={() => model.setSidebarVisible(true)}>
      {locale === 'zh-CN' ? '显示工作流列表' : 'Show workflows'}</button>}
    <button type="button" onClick={() => void model.commands.create(model.nav.selectedType)}>
      {locale === 'zh-CN' ? '新建工作流' : 'Create workflow'}</button></div>;
}

function WorkspaceErrors({ model }: { model: TradeWindWorkspace }) {
  const { sync } = model;
  const error = model.execution.error || sync.saveError || model.nav.error;
  return <>{error && <div className="tw-page__error" role="alert">{error}</div>}
    {model.store.revisionState.conflict && <div className="tw-page__error" role="alert">
      <span>{sync.conflictText} </span>
      <button type="button" onClick={() => void sync.handleReload()}>{sync.reloadLabel}</button>
      <button type="button" onClick={() => void sync.handleSaveCopy()}>{sync.copyLabel}</button>
    </div>}
  </>;
}
