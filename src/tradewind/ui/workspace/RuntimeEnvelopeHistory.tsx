import { useCallback, useState } from 'react';
import MarkdownText from '../../../engine/text-display/MarkdownText';
import type { WorkflowRun } from './records/records-client';
import { readWorkflowRunEvents } from './records/records-client';
import { useRecordQuery } from './records/useRecordQuery';
import type { HandoffState } from '../../types/handoff';

type EnvelopeText = { content: string; truncated?: boolean };
type EnvelopeRecord = { id: string; timestamp: string; source?: string; target?: string; body?: EnvelopeText };

export function EnvelopeContents({ value, id, zh }: { value: EnvelopeText; id: string; zh: boolean }) {
  return <div className="tw-envelope-content">
    {value.content.trim()
      ? <MarkdownText text={value.content} id={id} />
      : <p className="tw-runtime-muted">{zh ? '这封信封没有正文。' : 'This envelope has no text.'}</p>}
    {value.truncated && <p className="tw-runtime-muted">{zh ? '显示信封正文预览。' : 'Showing an excerpt of the envelope.'}</p>}
  </div>;
}

export function RuntimeEnvelopeHistory({ run, nodeId, live, transfers, zh }: {
  run: WorkflowRun; nodeId: string; live: boolean; transfers: HandoffState['lastHandoffs']; zh: boolean;
}) {
  if (live) return <EnvelopeList rows={transfers.slice(-4).sort((first, second) => first.receivedAt.localeCompare(second.receivedAt)).map(item => ({
    id: item.handoffId, source: item.source, target: item.target, timestamp: item.receivedAt,
    body: item.content === undefined ? undefined : { content: item.content, truncated: item.truncated },
  }))} run={run} zh={zh} openLatest />;
  return <ArchivedEnvelopes key={`${run.executionId}:${nodeId}`} run={run} nodeId={nodeId} zh={zh} />;
}

function ArchivedEnvelopes({ run, nodeId, zh }: { run: WorkflowRun; nodeId: string; zh: boolean }) {
  const { workflowId, executionId } = run;
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const cursor = cursors.at(-1);
  const load = useCallback(() => readWorkflowRunEvents({ workflowId, executionId,
    eventType: 'handoff-received', nodeId, cursor }), [workflowId, executionId, nodeId, cursor]);
  const history = useRecordQuery(JSON.stringify([workflowId, executionId, nodeId, cursor]), load);
  const next = history.data?.nextCursor;
  return <>
    {history.loading && <p className="tw-runtime-muted" role="status">{zh ? '正在读取信封…' : 'Reading envelopes…'}</p>}
    {history.error && <p className="tw-runtime-muted" role="alert">{history.error}</p>}
    {history.data && <EnvelopeList rows={history.data.items.map(item => ({
      id: String(item.eventOffset), timestamp: item.timestamp, source: item.source, target: item.target, body: item.handoffContent,
    }))} run={run} zh={zh} />}
    {history.data && (cursors.length > 1 || next) &&
      <nav className="tw-runtime-envelope-pages" aria-label={zh ? '信封历史分页' : 'Envelope history pages'}>
        <button type="button" disabled={cursors.length === 1} onClick={() => setCursors(previous => previous.slice(0, -1))}>
          {zh ? '上一页' : 'Previous'}</button>
        <button type="button" disabled={!next}
          onClick={() => { if (next) setCursors(previous => [...previous, next]); }}>{zh ? '下一页' : 'Next'}</button>
      </nav>}
  </>;
}

function EnvelopeList({ rows, run, zh, openLatest }: { rows: EnvelopeRecord[]; run: WorkflowRun; zh: boolean; openLatest?: boolean }) {
  const label = (id?: string) => run.graph.nodes.find(node => node.id === id)?.label ?? id ?? '—';
  if (!rows.length) return <p className="tw-runtime-muted">{zh ? '这个节点还没有交接记录。' : 'No handoffs for this node yet.'}</p>;
  return <div className="tw-envelope-history">
    {rows.map((item, index) => <details className="tw-envelope-history__item" key={item.id}
      open={index === (openLatest ? rows.length - 1 : 0)}>
      <summary><span>{label(item.source)} → {label(item.target)}</span>
        <time dateTime={item.timestamp}>{new Date(item.timestamp).toLocaleTimeString(zh ? 'zh-CN' : 'en-US')}</time></summary>
      {item.body ? <EnvelopeContents value={item.body} id={`${run.executionId}:${item.id}`} zh={zh} />
        : <p className="tw-runtime-muted">{zh ? '这条交接记录只保存了流转信息。' : 'This handoff record only contains routing information.'}</p>}
    </details>)}
  </div>;
}
