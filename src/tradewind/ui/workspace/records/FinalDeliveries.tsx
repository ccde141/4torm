import { useCallback, useState } from 'react';
import MarkdownText from '../../../../engine/text-display/MarkdownText';
import { ArchiveBody } from './ArchiveBody';
import { readFinalDeliveryPages } from './final-delivery-data';
import { readWorkflowRunArchive, type WorkflowRun, type WorkflowRunArchive } from './records-client';
import { useRecordQuery } from './useRecordQuery';
import './final-deliveries.css';

interface Props { run: WorkflowRun; english: boolean; refreshKey?: string | number }

export function FinalDeliveries({ run, english, refreshKey = '' }: Props) {
  const output = run.archives?.find(item => item.kind === 'output');
  const title = english ? 'Delivery results' : '交付结果';
  return <section className="tw-final-deliveries" aria-label={title}>
    <h4 className="tw-final-deliveries__title">{title}</h4>
    {output?.state === 'available'
      ? <DeliveryArchive run={run} archive={output} english={english} refreshKey={refreshKey} />
      : <p className="tw-final-deliveries__empty">{run.status === 'running'
        ? (english ? 'Waiting for the workflow to deliver its results.' : '等待工作流提交交付结果。')
        : (english ? 'This run has no saved delivery.' : '本次运行没有已保存的交付。')}</p>}
  </section>;
}

function DeliveryArchive({ run, archive, english, refreshKey }: Props & { archive: WorkflowRunArchive }) {
  const { workflowId, executionId } = run;
  const load = useCallback((signal: AbortSignal) => readFinalDeliveryPages((offset, revision) =>
    readWorkflowRunArchive(workflowId, executionId, { kind: 'output' }, offset, { revision, signal })),
  [workflowId, executionId]);
  const identity = JSON.stringify([workflowId, executionId]);
  const query = useRecordQuery(identity, load, refreshKey);
  const [showOriginal, setShowOriginal] = useState(false);
  return <>
    {query.loading && query.data === undefined && <p role="status" className="tw-final-deliveries__empty">{english
      ? 'Loading delivery…' : '正在读取交付…'}</p>}
    {query.error && <p role="alert" className="tw-final-deliveries__error">{query.error}</p>}
    {query.data === null && <details className="tw-final-deliveries__original"
      onToggle={event => setShowOriginal(event.currentTarget.open)}>
      <summary>{english ? 'Read original delivery by section' : '分段查看交付原文'}</summary>
      {showOriginal && <ArchiveBody workflowId={workflowId} executionId={executionId} archive={archive}
        english={english} refreshKey={String(refreshKey)} />}
    </details>}
    {query.data?.length === 0 && <p className="tw-final-deliveries__empty">{english
      ? 'No saved delivery content.' : '没有已保存的交付正文。'}</p>}
    {!!query.data?.length && <div className="tw-final-deliveries__list">{query.data.map((item, index) => {
      const source = typeof item.source === 'string' && item.source.trim() ? item.source : undefined;
      const sourceLabel = run.graph.nodes.find(node => node.id === source)?.label ?? source;
      const date = typeof item.timestamp === 'string' || typeof item.timestamp === 'number'
        ? new Date(item.timestamp) : undefined;
      const validDate = date && Number.isFinite(date.getTime()) ? date : undefined;
      const itemId = `${identity}:${index}`;
      return <article className="tw-final-delivery" key={itemId}>
        {(sourceLabel || validDate) && <header className="tw-final-delivery__meta">
          {sourceLabel && <strong>{sourceLabel}</strong>}
          {validDate && <time dateTime={validDate.toISOString()}>{validDate.toLocaleString(english ? 'en-US' : 'zh-CN')}</time>}
        </header>}
        <div className="tw-final-delivery__body">
          <MarkdownText id={itemId} text={item.content} />
        </div>
      </article>;
    })}</div>}
  </>;
}
