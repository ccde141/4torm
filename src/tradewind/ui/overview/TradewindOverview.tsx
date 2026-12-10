import type { RefObject } from 'react';
import { IconTrigger } from '../../../components/common/ControlPrimitives';
import { useLocale } from '../../../i18n/LocaleContext';
import type { TradeWindWorkspace } from '../workspace/useTradeWindWorkspace';
import { CoordinatorOverview } from './CoordinatorOverview';
import { WorkflowActivity } from './WorkflowActivity';
import './tradewind-overview.css';

export function TradewindOverview({ model, panelRef }: {
  model: TradeWindWorkspace;
  panelRef: RefObject<HTMLDivElement | null>;
}) {
  const { t } = useLocale();
  return <div ref={panelRef} className="tw-overview">
    <header className="tw-overview__heading">
      <IconTrigger aria-label={t('tradewind.overview.toggleWorkflows')} aria-controls="tw-workflow-sidebar"
        aria-expanded={model.sidebarVisible} onClick={() => model.setSidebarVisible(!model.sidebarVisible)}>
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
          <rect x="3" y="4" width="18" height="16" rx="3" /><path d="M9 4v16" />
        </svg>
      </IconTrigger>
      <h1 data-workspace-caption>{t('tradewind.overview.title')}</h1>
    </header>
    <CoordinatorOverview />
    <WorkflowActivity probes={model.execution.probes} workflows={model.items} observationError={model.execution.catalogError}
      observationLoading={model.execution.catalogLoading}
      onOpenRun={model.openRun} onOpenRecord={model.openRecord} />
  </div>;
}
