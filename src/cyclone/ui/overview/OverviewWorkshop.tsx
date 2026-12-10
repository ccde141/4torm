import { invokeFeature, type CollaborationProbeItem } from '../../../api/collaboration';
import { useConsoleText } from '../console/console-text';
import type { RoomSummary, SeatSummary, WorkshopSummary } from '../pages/cyclone-page-model';
import type { ReaderSelection } from './CoordinatorReader';
import { useOverviewRead } from './useOverviewRead';

export function OverviewWorkshop({ workshop, active, operations, uncertain, onOpen, onRead }: {
  workshop: WorkshopSummary; active: boolean; operations?: CollaborationProbeItem[]; uncertain: boolean;
  onOpen(): void; onRead(selection: ReaderSelection): void;
}) {
  const text = useConsoleText();
  const summary = useOverviewRead(workshop.id, active, signal => invokeFeature<{ seats: SeatSummary[]; rooms: RoomSummary[] }>(
    'cyclone', 'summarizeWorkshop', { workshopId: workshop.id }, undefined, { signal }));
  const items = operations?.filter(item => item.parentOperationId === workshop.id) ?? [];
  return <article className="cy-overview__workshop"><header>
    <p>{text('工位与会议', 'Seats and meetings')}</p>
    <button className="cy-overview__action" onClick={onOpen}>{text('进入工作室', 'Open workshop')} ↗</button></header>
    {summary.error && <p role="alert" className="cy-overview__error">{summary.error}</p>}
    {!summary.data && !summary.error && <p role="status">{text('正在读取会话…', 'Loading conversations…')}</p>}
    {[...(summary.data?.seats ?? []).map(seat => ({ ...seat, kind: 'seat' as const })),
      ...(summary.data?.rooms ?? []).map(room => ({ ...room, kind: 'room' as const }))].map(item => {
      const fact = items.find(fact => fact.operationId === `${item.kind}:${workshop.id}:${item.id}`);
      return <button data-cyclone-nav key={`${item.kind}:${item.id}`} className="cy-overview__conversation" onClick={() => onRead({
        kind: item.kind, workshopId: workshop.id, id: item.id, title: item.title, workshop,
      })}><span><strong>{item.title}</strong><small>{item.kind === 'seat' ? text('工位会话', 'Seat conversation') : text('会议', 'Meeting')}</small></span>
        <span className="cy-overview__status" data-status={uncertain ? 'unknown' : fact?.status}>{uncertain || !operations ? text('状态待确认', 'Unconfirmed')
          : 'pending' in item && item.pending ? text('等待人类答复', 'Awaiting a human reply')
            : fact ? text(...operationLabels[fact.status]) : text('空闲', 'Idle')}</span>
        <p>{item.preview || fact?.resultSummary || fact?.waitingReason || ('duty' in item && item.duty) || text('打开查看会话内容 · 只读', 'Open conversation · read only')}</p>
      </button>;
    })}
    {summary.data && summary.data.seats.length + summary.data.rooms.length === 0 && <p>{text('暂无工位或会议', 'No seats or meetings yet')}</p>}
  </article>;
}
export function workshopActivity(workshopId: string, operations: CollaborationProbeItem[] | undefined, uncertain: boolean): {
  status: string; label: [string, string];
} {
  if (uncertain || !operations) return { status: 'unknown', label: ['状态待确认', 'State unconfirmed'] };
  const items = operations.filter(item => item.parentOperationId === workshopId);
  const running = items.filter(item => ['queued', 'running', 'waiting'].includes(item.status)).length;
  const failed = items.filter(item => ['failed', 'crashed'].includes(item.status)).length;
  return running ? { status: 'running', label: [`${running} 项进行中`, `${running} in progress`] }
    : failed ? { status: 'failed', label: [`${failed} 项运行异常`, `${failed} failures`] }
      : { status: 'idle', label: ['空闲', 'Idle'] };
}
const operationLabels: Record<CollaborationProbeItem['status'], [string, string]> = {
  idle: ['空闲', 'Idle'], queued: ['排队中', 'Queued'], running: ['执行中', 'Running'], waiting: ['等待中', 'Waiting'],
  completed: ['已完成', 'Completed'], aborted: ['已中止', 'Aborted'], failed: ['执行失败', 'Failed'], crashed: ['运行中断', 'Interrupted'],
};
