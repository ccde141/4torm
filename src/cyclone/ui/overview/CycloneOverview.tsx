import { useLayoutEffect, useState } from 'react';
import { observeAllFeature } from '../../../api/collaboration';
import { GroupStatusIcon } from '../../../components/common/ControlPrimitives';
import type { Agent } from '../../../types';
import { useConsoleText } from '../console/console-text';
import { ConsoleIcon } from '../console/ConsoleIcon';
import { CycloneCoordinatorControl } from '../pages/CycloneCoordinatorControl';
import { useCyclonePanelSwitch } from '../pages/useCyclonePanelSwitch';
import type { WorkshopSummary } from '../pages/cyclone-page-model';
import { CoordinatorReader, type ReaderSelection } from './CoordinatorReader';
import { CoordinatorHelp } from './CoordinatorHelp';
import { workshopActivity } from './OverviewWorkshop';
import { readCoordinatorCalls } from './coordinator-client';
import { callLabels, type CoordinatorCall } from './coordinator-model';
import { useOverviewRead } from './useOverviewRead';

export function CycloneOverview({ active, agents, workshops, onOpenWorkshop, onOpenSource }: {
  active: boolean; agents: Agent[]; workshops: WorkshopSummary[]; onOpenWorkshop(id: string): void; onOpenSource?(sessionId: string): void;
}) {
  const text = useConsoleText();
  const [page, setPage] = useState(0);
  const [workshopPage, setWorkshopPage] = useState(0);
  const [selection, setSelection] = useState<ReaderSelection | null>(null);
  const recentList = useCyclonePanelSwitch<HTMLDivElement>();
  const workshopList = useCyclonePanelSwitch<HTMLDivElement>();
  const calls = useOverviewRead(`calls:${page}`, active, signal => readCoordinatorCalls(page, signal), recentList.switchPanel);
  const operations = useOverviewRead('workshop-operations', active, signal => observeAllFeature('cyclone', {
    limit: 100, fields: ['parentOperationId', 'phase', 'runId', 'updatedAt', 'resultSummary', 'waitingReason'],
  }, signal));
  const counts = calls.data?.counts;
  const workshopPages = Math.max(1, Math.ceil(workshops.length / 4));
  const visibleWorkshopPage = Math.min(workshopPage, workshopPages - 1);
  useLayoutEffect(() => { if (recentList.panelRef.current) recentList.panelRef.current.scrollTop = 0; }, [calls.data?.page, recentList.panelRef]);
  useLayoutEffect(() => { if (workshopList.panelRef.current) workshopList.panelRef.current.scrollTop = 0; }, [visibleWorkshopPage, workshopList.panelRef]);
  const visibleWorkshops = workshops.slice(visibleWorkshopPage * 4, (visibleWorkshopPage + 1) * 4);
  const currentCall = calls.data?.items.find(item => item.status === 'running') ?? calls.data?.items[0];
  const tone = !counts || calls.error ? 'idle' : counts.working ? 'working' : counts.attention ? 'attention' : 'ready';
  const openCall = (call: CoordinatorCall) => setSelection({ kind: 'call', call, title: call.sourceTitle || text('气旋统筹', 'Cyclone coordinator') });
  const sourceName = (call: CoordinatorCall) => call.sourceTitle || ('sessionId' in call.source
    ? call.sourceUnavailable ? text('来源会话暂不可读', 'Source unavailable') : text('未命名或已移除的会话', 'Untitled or removed session')
    : text('功能区会话', 'Feature conversation'));
  const sourceAgent = (call: CoordinatorCall) => {
    const source = call.source;
    return 'agentId' in source ? agents.find(agent => agent.id === source.agentId)?.name ?? text('季风会话', 'Monsoon conversation')
      : source.feature;
  };
  return <section className="cy-overview" aria-label={text('气旋总览', 'Cyclone overview')}>
    <header className="cy-overview__heading">
      <h1>{text('总览', 'Overview')}</h1>
      <button className="cy-overview__action" onClick={() => { calls.refresh(); operations.refresh(); }}>
        {text('刷新状态', 'Refresh')}</button>
    </header>
    <div className="cy-overview__top">
      <section className="cy-overview__coordinator work-tile" data-work-tone={tone} aria-label={text('气旋统筹', 'Cyclone coordinator')}>
        <CoordinatorHelp />
        <button className="cy-coordinator-card" aria-haspopup="dialog"
          disabled={!currentCall} onClick={() => { if (currentCall) openCall(currentCall); }}>
          <span className="cy-coordinator-card__identity"><GroupStatusIcon /><strong>{text('气旋统筹', 'Cyclone coordinator')}</strong></span>
          <span className="cy-overview__status">{tone === 'idle' ? text('状态待确认', 'State unconfirmed') : tone === 'working' ? text('工作中', 'Working') : tone === 'attention' ? text('需要关注', 'Needs attention') : text('空闲', 'Idle')}</span>
          <span className="cy-coordinator-card__hint">{currentCall ? text('查看统筹会话', 'Read coordinator conversations') : text('暂无交办', 'No requests yet')} <span aria-hidden="true">↗</span></span>
        </button>
        <div className="cy-overview__metrics">
          <Metric value={counts?.working} label={text('进行中', 'In progress')} tone="running" />
          <Metric value={counts?.attention} label={text('待处理', 'Attention')} tone="question" />
          <Metric value={counts?.delivered} label={text('已交付', 'Delivered')} tone="delivery" />
        </div>
        <div className="cy-overview__coordinator-settings"><span>{text('设置', 'Settings')}</span><CycloneCoordinatorControl /></div>
      </section>
      <section className="cy-overview__recent" aria-label={text('最近事务', 'Recent requests')}>
        <header><ConsoleIcon name="recent" /><h2>{text('最近事务', 'Recent requests')}</h2>
          <small>{calls.data ? text(`${calls.data.total} 次交办`, `${calls.data.total} requests`) : '—'}</small></header>
        <div ref={recentList.panelRef} className="cy-overview__recent-body" tabIndex={0} role="region"
          aria-busy={!calls.error && calls.key !== `calls:${page}`} aria-label={text('最近事务列表', 'Recent request list')}>
        {calls.error && <p role="alert" className="cy-overview__error">{text('工作记录暂未更新：', 'Work records could not be refreshed: ')}{calls.error}</p>}
        {!calls.data && !calls.error && <p role="status">{text('正在读取工作记录…', 'Loading work records…')}</p>}
        {calls.data?.total === 0 && <p className="cy-overview__hint">{text('暂无交办记录', 'No requests yet')}</p>}
        <div className="cy-overview__record-list">{calls.data?.items.map(call =>
          <button key={call.id} className="cy-overview__record" onClick={() => openCall(call)} aria-haspopup="dialog">
            <span className="cy-overview__record-text"><strong>{call.objective}</strong>
              <small>{sourceAgent(call)} · {sourceName(call)}</small></span>
            <span className="cy-overview__record-meta"><span className="cy-overview__status" data-status={call.status}>{text(...callLabels[call.status])}</span>
              <time dateTime={call.updatedAt}>{new Date(call.updatedAt).toLocaleString()}</time></span><ConsoleIcon name="arrow" />
          </button>)}</div>
        </div>
        {calls.data && calls.data.total > 40 && <nav className="cy-overview__pagination" aria-label={text('调用记录分页', 'Request pages')}>
          <button data-cyclone-nav disabled={page === 0} onClick={() => setPage(value => value - 1)}>{text('上一页', 'Previous')}</button>
          <span>{page + 1} / {Math.ceil(calls.data.total / 40)}</span>
          <button data-cyclone-nav disabled={(page + 1) * 40 >= calls.data.total} onClick={() => setPage(value => value + 1)}>{text('下一页', 'Next')}</button></nav>}
      </section>
    </div>
    <section className="cy-overview__workshops"><header className="cy-overview__section-heading"><h2>{text('工作室概况', 'Workshops')}</h2><span>{text(`${workshops.length} 个工作室`, `${workshops.length} workshops`)}</span></header>
      {operations.error && <p role="alert" className="cy-overview__error">{text('运行状态暂不可确认：', 'Runtime state unavailable: ')}{operations.error}</p>}
      {workshops.length === 0 && <div className="cy-overview__empty">{text('还没有工作室。可以从左侧新建，或交由统筹组织。', 'No workshops yet. Create one from the sidebar or delegate its setup.')}</div>}
      {workshops.length > 0 && <div className="cy-overview__workshop-list">
      <div ref={workshopList.panelRef} className="cy-overview__workshop-list-body" role="region" aria-label={text('工作室列表', 'Workshop list')} tabIndex={0}>{visibleWorkshops.map(workshop => {
        const activity = workshopActivity(workshop.id, operations.data, !!operations.error);
        return <div key={workshop.id} className="cy-overview__workshop-group">
          <button className="cy-overview__workshop-entry" aria-haspopup="dialog"
            onClick={() => setSelection({ kind: 'workshop', workshop, title: workshop.title })}>
            <ConsoleIcon name="folder" /><span className="cy-overview__record-text"><strong>{workshop.title}</strong>
              <small>{text(`${workshop.seatCount} 个工位 · ${workshop.roomCount} 个会议`, `${workshop.seatCount} seats · ${workshop.roomCount} rooms`)}</small></span>
            <span className="cy-overview__status" data-status={activity.status}>{text(...activity.label)}</span>
            <ConsoleIcon name="arrow" />
          </button>
        </div>;
      })}</div>
      {workshopPages > 1 && <nav className="cy-overview__pagination" aria-label={text('工作室分页', 'Workshop pages')}>
        <button data-cyclone-nav disabled={visibleWorkshopPage === 0} onClick={() => workshopList.switchPanel(() => setWorkshopPage(visibleWorkshopPage - 1))}>{text('上一页', 'Previous')}</button>
        <span>{visibleWorkshopPage + 1} / {workshopPages}</span>
        <button data-cyclone-nav disabled={visibleWorkshopPage + 1 >= workshopPages} onClick={() => workshopList.switchPanel(() => setWorkshopPage(visibleWorkshopPage + 1))}>{text('下一页', 'Next')}</button>
      </nav>}
      </div>}
    </section>
    <CoordinatorReader selection={selection} active={active} calls={calls.data?.items ?? []}
      operations={operations.data} uncertain={!!operations.error}
      onOpenWorkshop={id => { setSelection(null); onOpenWorkshop(id); }}
      onOpenSource={onOpenSource ? id => { setSelection(null); onOpenSource(id); } : undefined} onClose={() => setSelection(null)}
      onSelect={setSelection} />
  </section>;
}

function Metric({ value, label, tone }: { value?: number; label: string; tone: string }) {
  return <div className="cy-overview__metric" data-status={tone}><strong>{value ?? '—'}</strong><span>{label}</span></div>;
}
