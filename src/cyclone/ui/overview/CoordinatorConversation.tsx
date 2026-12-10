import type { RefObject } from 'react';
import { renderTextWithCode } from '../../../engine/markdown';
import BoundedMessageText from '../../../components/chat/BoundedMessageText';
import { StreamInkText } from '../../../components/common/StreamInkText';
import { useCycloneMessageEntrance } from '../pages/useCycloneMessageEntrance';
import { useConsoleText } from '../console/console-text';
import { callLabels, type CoordinatorCall } from './coordinator-model';
import { coordinatorSources, type TraceEntry } from './coordinator-stream-model';
import { useCoordinatorStream } from './useCoordinatorStream';

export function CoordinatorConversation({ call, calls, active, viewport, onSelect, onOpenSource }: {
  call: CoordinatorCall; calls: CoordinatorCall[]; active: boolean; viewport: RefObject<HTMLDivElement | null>;
  onSelect(call: CoordinatorCall): void; onOpenSource?(sessionId: string): void;
}) {
  const text = useConsoleText();
  const stream = useCoordinatorStream(call.id, active);
  const record = stream.record;
  const running = stream.connected && record?.status === 'running';
  useCycloneMessageEntrance(viewport, active && record ? call.id : null);
  const groups = coordinatorSources(calls);
  const group = groups.find(items => items.some(item => item.id === call.id)) ?? [call];
  const entries = stream.trace?.entries ?? [];
  const incoming = record ? [{ id: 'objective', text: record.objective, createdAt: record.createdAt }, ...record.commands] : [];
  const timeline = [
    ...incoming.map(item => ({ key: `in-${item.id}`, at: item.createdAt, incoming: item.text })),
    ...(record?.reports ?? []).map(item => ({ key: `report-${item.id}`, at: item.createdAt, report: item.text })),
    ...entries.filter(entry => entry.type !== 'finish' && entry.type !== 'tool-result')
      .map(entry => ({ key: `trace-${entry.seq}`, at: entry.timestamp, entry })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  return <div className="cy-coordinator-conversation">
    <div className="cy-coordinator-conversation__toolbar">
      <details className="cy-coordinator-conversation__sources"><summary>{call.sourceTitle || text('来源会话', 'Source conversation')} ⌄</summary>
        <div>{groups.map(items => <button data-cyclone-nav key={items[0].id} aria-pressed={items.some(item => item.id === call.id)}
          onClick={event => { onSelect(items[0]); event.currentTarget.closest('details')?.removeAttribute('open'); }}>
          {items[0].sourceTitle || text('未命名会话', 'Untitled conversation')}</button>)}</div>
      </details>
      {'sessionId' in call.source && <button className="cy-overview__action" disabled={!onOpenSource}
        onClick={() => { if ('sessionId' in call.source) onOpenSource?.(call.source.sessionId); }}>{text('前往季风会话 ↗', 'Open in Monsoon ↗')}</button>}
    </div>
    {group.length > 1 && <details className="cy-coordinator-conversation__history"><summary>{text('本会话的其他交办', 'Other requests from this conversation')} · {group.length}</summary>
      {group.map(item => <button data-cyclone-nav key={item.id} aria-pressed={item.id === call.id} onClick={() => onSelect(item)}>
        <span>{item.objective}</span><small>{text(...callLabels[item.status])}</small></button>)}</details>}
    <p className="cy-overview__hint" role="status">{!stream.connected ? text('正在连接统筹事件流…', 'Connecting to coordinator…')
      : text(...callLabels[record?.status ?? call.status])}</p>
    {stream.error && <p role="alert" className="cy-overview__error">{stream.error}</p>}
    {stream.trace === null && <p className="cy-overview__hint">{text('这次交办未保存推理过程，以下仅有已记录的交办与回报。', 'No inference trace was saved for this request. Only retained instructions and reports are shown.')}</p>}
    {stream.trace?.truncated && <p className="cy-overview__hint">{text('过程记录有截断，显示已保留的内容。', 'The trace is truncated; retained content is shown.')}</p>}
    {timeline.map(item => <article className="cy-overview__bubble" key={item.key} data-cyclone-message={item.key}
      data-cyclone-streaming={running && 'entry' in item && (item.entry.type === 'token' || item.entry.type === 'reasoning') || undefined}>
      {'incoming' in item ? <><header><strong>{'sessionId' in call.source ? text('季风来信', 'Monsoon request') : text('交办来信', 'Incoming request')}</strong><time>{new Date(item.at).toLocaleString()}</time></header>{renderTextWithCode(item.incoming, item.key)}</>
        : 'report' in item ? <><header><strong>{text('统筹回报', 'Coordinator report')}</strong></header>{renderTextWithCode(item.report, item.key)}</>
          : <TraceBubble entry={item.entry} entries={entries} running={running} />}
    </article>)}
  </div>;
}

function TraceBubble({ entry, entries, running }: { entry: TraceEntry; entries: TraceEntry[]; running: boolean }) {
  const text = useConsoleText();
  if (entry.type === 'turn') return <span className="cy-overview__hint">{text(`统筹第 ${entry.generation} 轮`, `Coordinator turn ${entry.generation}`)}</span>;
  if (entry.type === 'reasoning') return <details open={running && entry === entries.at(-1)}><summary>{text('思考', 'Reasoning')}</summary>
    <BoundedMessageText text={entry.text} id={`reason-${entry.seq}`} ink={StreamInkText} /></details>;
  if (entry.type === 'tool-call') {
    const following = entries.find(item => item.seq > entry.seq && ['tool-call', 'tool-result', 'finish', 'turn'].includes(item.type));
    const result = following?.type === 'tool-result' && following.tool === entry.tool ? following : undefined;
    const executing = running && !following;
    return <details><summary><code>{entry.tool}</code><span className="cy-overview__status" data-status={result ? result.ok === false ? 'failed' : 'completed' : executing ? 'running' : 'unknown'}>
      {result ? result.ok === false ? text('失败', 'Failed') : text('已返回', 'Returned') : executing ? text('执行中', 'Running') : text('未记录返回结果', 'No recorded result')}</span></summary>
      <pre>{entry.text}</pre>{result && renderTextWithCode(result.text, `result-${result.seq}`)}
      {(entry.truncated || result?.truncated) && <p className="cy-overview__hint">{text('内容已截断', 'Content truncated')}</p>}</details>;
  }
  return <><header><strong>{entry.type === 'error' ? text('执行异常', 'Execution error') : text('气旋统筹', 'Cyclone coordinator')}</strong></header>
    <BoundedMessageText text={entry.text} id={`output-${entry.seq}`} ink={entry.type === 'token' ? StreamInkText : undefined} /></>;
}
