import { useMemo, useRef, useState, type Ref } from 'react';
import BoundedText from '../../engine/text-display/BoundedText';
import { useLocale } from '../../i18n/LocaleContext';
import type { ChatMessage } from '../../types';
import type { InheritedDelegation } from '../../../server/src/shared/monsoon-branch-history.js';
import { formatTimestamp } from '../../utils/time';
import type { CollaborationActivity } from './collaboration-timeline';
import { projectExternalAssignments, type ExternalAssignment, type ExternalAssignmentFocus } from './external-assignments';
import { ActivityRoute } from './MonsoonCollaborationActivity';

export type { ExternalAssignmentFocus } from './external-assignments';

const zh = {
  inherited: '分支继承记录', details: '复制时的派工记录',
  title: '功能区委托', followUp: '跟进中', finished: '已结束', unnamed: '功能区委托',
  empty: '本会话暂无功能区委托。', loading: '正在读取功能区委托…',
  unavailable: '暂时无法读取协作动态。', missing: '暂未找到这项委托的记录。', progress: '委托进展',
  reports: '回报', receipt: '协作回执', recorded: '已有记录', tools: '派工工具记录', partial: '仅保存了部分内容。',
  queued: '已排队', running: '执行中', waiting: '等待后续执行', paused: '已暂停', pendingAcceptance: '已交付 · 待验收',
};
const en: typeof zh = {
  inherited: 'Inherited from the source', details: 'Dispatch record at the time of copying',
  title: 'Feature-area delegations', followUp: 'In progress', finished: 'Ended', unnamed: 'Feature-area delegation',
  empty: 'This session has no feature-area delegations.', loading: 'Reading feature-area delegations…',
  unavailable: 'Collaboration updates are temporarily unavailable.', missing: 'This delegation is not available in the current records.', progress: 'Delegation progress',
  reports: 'Reports', receipt: 'Collaboration receipts', recorded: 'Recorded', tools: 'Dispatch tool record', partial: 'Only part of this report was saved.',
  queued: 'Queued', running: 'Running', waiting: 'Waiting for continuation', paused: 'Paused', pendingAcceptance: 'Delivered · Awaiting acceptance',
};

function useWords() {
  const { locale, t } = useLocale();
  const w = locale === 'en-US' ? en : zh;
  const label = (status: ExternalAssignment['status']) => {
    switch (status) {
      case 'recorded': case 'queued': case 'running': case 'waiting': case 'paused': return w[status];
      case 'delivery': return w.pendingAcceptance;
      default: return t(`chat.collaboration.${status}`);
    }
  };
  return { w, t, label };
}

function area(item: ExternalAssignment) {
  const route = item.route;
  if (!route) return item.feature;
  return (route.stage === 'dispatched' || route.stage === 'accepted' ? route.target : route.source).title;
}

function heading(item: ExternalAssignment, fallback: string) {
  return item.objective?.split(/\r?\n/, 1)[0]?.trim() || area(item) || fallback;
}

function tone(assignment: ExternalAssignment) {
  if (assignment.copied) return 'idle';
  switch (assignment.status) {
    case 'failure': return 'error';
    case 'dispatched': case 'progress': case 'running': case 'queued': return 'working';
    case 'question': return 'attention';
    case 'delivery': case 'accepted': return 'success';
    default: return 'idle';
  }
}

export function MonsoonExternalAssignments({ activities, messages, inherited, focus, connection = 'ready', active }: {
  activities: readonly CollaborationActivity[];
  messages: readonly ChatMessage[];
  inherited?: readonly InheritedDelegation[];
  focus?: ExternalAssignmentFocus;
  connection?: 'loading' | 'ready' | 'unavailable';
  active: boolean;
}) {
  const { w, label } = useWords();
  const detail = useRef<HTMLElement>(null);
  const rows = useMemo(() => projectExternalAssignments(activities, messages, focus, inherited), [activities, messages, focus, inherited]);
  const [selection, select] = useState<{ id?: string; focus?: ExternalAssignmentFocus }>({ id: focus?.id, focus });
  const selectedId = focus && focus !== selection.focus ? focus.id : selection.id ?? rows[0]?.id;
  if (selectedId !== selection.id || focus !== selection.focus) select({ id: selectedId, focus });
  const selected = rows.find(item => item.id === selectedId);
  const groups = [
    { title: w.followUp, items: rows.filter(item => !item.copied && !item.finished) },
    { title: w.finished, items: rows.filter(item => !item.copied && item.finished) },
    { title: w.inherited, items: rows.filter(item => item.copied) },
  ];
  const connectionNote = connection === 'loading' ? w.loading : connection === 'unavailable' ? w.unavailable : undefined;
  const openAssignment = (id: string) => {
    select({ id, focus });
    if (matchMedia('(max-width: 700px)').matches) {
      requestAnimationFrame(() => detail.current?.scrollIntoView({ block: 'nearest' }));
    }
  };
  return <div className="monsoon-collab-workspace__split">
    <nav className="monsoon-collab-workspace__list" aria-label={w.title}>
      {connectionNote && rows.length > 0 && <p role="status">{connectionNote}</p>}
      {groups.map(({ title, items }) => items.length > 0 && <section className="monsoon-collab-workspace__group" key={title}>
        <h3>{title}<span>{items.length}</span></h3>
        <ul>{items.map(item => <li key={item.id}>
          <button type="button" className="monsoon-collab-workspace__item work-tile work-control"
            aria-pressed={item.id === selectedId} data-work-tone={tone(item)} data-collaboration-id={item.id}
            title={heading(item, w.unnamed)} onClick={() => openAssignment(item.id)}>
            <strong>{heading(item, w.unnamed)}</strong>
            <span className="monsoon-collab-workspace__meta">
              <span>{item.objective ? area(item) : formatTimestamp(item.updatedAt)}</span><span>{label(item.status)}</span>
            </span>
          </button>
        </li>)}</ul>
      </section>)}
    </nav>
    {selected ? <AssignmentDetail key={selected.id} item={selected} active={active} element={detail} />
      : <article className="monsoon-collab-workspace__detail">
        <p>{connectionNote ?? (selectedId ? w.missing : w.empty)}</p>
      </article>}
  </div>;
}

function AssignmentDetail({ item, active, element }: { item: ExternalAssignment; active: boolean; element: Ref<HTMLElement> }) {
  const { w, t, label } = useWords();
  const title = heading(item, w.unnamed);
  const objective = item.objective?.slice(title.length).trim();
  const receiptEvents = item.events.filter(event => event.receiptCount);
  const receiptIds = [...new Set(item.reports.flatMap(report => report.receiptIds))];
  const hasReceipts = receiptEvents.length > 0 || receiptIds.length > 0;
  return <article ref={element} className="monsoon-collab-workspace__detail" data-collaboration-id={item.id} aria-label={title}>
    <header className="monsoon-collab-workspace__detail-head">
      <div>
        {(item.route || item.feature) && <p className="monsoon-collab-workspace__route">
          {item.route ? <ActivityRoute activity={item.route} /> : item.feature}
        </p>}
        <h3>{title}</h3>
      </div>
      <strong className="monsoon-collab-workspace__state" data-work-tone={tone(item)} aria-live={active ? 'polite' : undefined}>
        {label(item.status)}
      </strong>
    </header>
    {objective && <p className="monsoon-collab-workspace__objective"><BoundedText text={objective} /></p>}
    {item.inherited && <details className="monsoon-collab-workspace__fold">
      <summary>{w.details}</summary>
      <pre className="monsoon-dispatch-output"><BoundedText text={JSON.stringify({ commands: item.inherited.commands, events: item.inherited.events,
        toolResults: item.inherited.toolResults, handoffs: item.inherited.handoffs }, null, 2)} /></pre>
    </details>}
    {item.events.length > 0 && <ol className="monsoon-collab-workspace__timeline" aria-label={w.progress}>
      {item.events.map(event => <li key={event.id} data-stage={event.stage}>
        <time dateTime={event.timestamp} title={formatTimestamp(event.timestamp, true)}>{formatTimestamp(event.timestamp)}</time>
        <span>{t(`chat.collaboration.${event.stage}`)}</span><small><ActivityRoute activity={event} /></small>
      </li>)}
    </ol>}
    {item.reports.length > 0 && <details className="monsoon-collab-workspace__fold" open>
      <summary>{w.reports}</summary>
      {item.reports.map(report => <div key={report.id}>
        <small>{t(`chat.collaboration.${report.kind === 'information' ? 'progress' : report.kind}`)}</small>
        <p><BoundedText text={report.text} id={report.id} /></p>
        {report.partial && <small>{w.partial}</small>}
      </div>)}
    </details>}
    {hasReceipts && <details className="monsoon-collab-workspace__fold">
      <summary>{w.receipt}</summary>
      {receiptEvents.map(event => <p key={event.id}>
        {formatTimestamp(event.timestamp)} · {t(`chat.collaboration.${event.stage}`)} · {t('chat.collaboration.receipts', { count: event.receiptCount! })}
      </p>)}
      {receiptIds.map(id => <p key={id}><code>{id}</code></p>)}
    </details>}
    {item.tool && <details className="monsoon-collab-workspace__fold">
      <summary>{w.tools}</summary>
      <dl className="monsoon-dispatch-fields">
        <dt>{t('chat.tool.params')} · <code>{item.tool.tool}</code></dt>
        <dd><pre><BoundedText text={JSON.stringify(item.tool.args, null, 2)} /></pre></dd>
        {item.tool.result && <><dt>{t('chat.tool.result')}</dt><dd><pre><BoundedText text={item.tool.result} /></pre></dd></>}
      </dl>
    </details>}
  </article>;
}
