import { CloseIcon } from '../CloseIcon';
import { useLocale } from '../../../i18n/LocaleContext';
import type { WorkflowNode } from '../../types';
import type { WorkflowNodeStatus } from '../hooks/useWorkflowNodeStatus';
import BoundedText from '../../../engine/text-display/BoundedText';
import type { EnvelopeBatchPreview, HandoffState, StrictNodeEnvelopes } from '../../types/handoff';
import { runtimeNodeSummary } from './runtime-node-presentation';
import { EnvelopeContents, RuntimeEnvelopeHistory } from './RuntimeEnvelopeHistory';
import type { WorkflowRun } from './records/records-client';
import { FinalDeliveries } from './records/FinalDeliveries';

export function RuntimeNodeDetails({ node, status, live, onClose, handoff, run, strictEnvelopes }: {
  node: WorkflowNode; status?: WorkflowNodeStatus; live: boolean; onClose: () => void;
  handoff?: HandoffState; run: WorkflowRun; strictEnvelopes?: StrictNodeEnvelopes;
}) {
  const { locale } = useLocale();
  const zh = locale === 'zh-CN';
  const queue = handoff?.nodes.find(item => item.nodeId === node.id);
  const current = live ? queue?.currentEnvelope : undefined;
  const gateContent = live ? status?.humanGate?.envelopeContent : undefined;
  const body = gateContent !== undefined ? { content: gateContent } : current;
  const strictCurrent = live && gateContent === undefined ? strictEnvelopes?.current : undefined;
  const strictPrevious = live ? strictEnvelopes?.previous : undefined;
  const draft = live ? status?.outgoingDraft : undefined;
  const summary = runtimeNodeSummary(node, status, live, Boolean(queue?.envelopeId || strictCurrent || status?.envelopePending), zh);
  const hasDeliveries = node.type === 'output' && run.archives?.some(item => item.kind === 'output' && item.state === 'available');
  const transfers = handoff?.lastHandoffs.filter(item => (item.target === node.id || item.source === node.id)
    && item.activationId !== queue?.activationId) ?? [];
  const source = current?.source ? run.graph.nodes.find(item => item.id === current.source)?.label : undefined;
  const showPast = node.type !== 'note' && (!live || strictPrevious ||
    (run.graph.orchestration === 'handoff' && (!body || transfers.length > 0)));
  const state = hasDeliveries && run.status === 'completed'
    ? { label: zh ? '已交付' : 'Delivered', tone: 'complete' } : summary;
  return <aside className="tw-runtime-details tw-inspector glass-chat-panel" aria-label={zh ? '节点详情' : 'Node details'}>
    <header className="tw-inspector__header">
      <h3>{node.label}</h3>
      <button type="button" className="tw-close-control tw-runtime-close" onClick={onClose} aria-label={zh ? '关闭节点详情' : 'Close node details'}><CloseIcon /></button>
    </header>
    <div className="tw-inspector__body">
      <section className="tw-inspector__state">
        <h4>{zh ? '节点状态' : 'Node status'}</h4>
        <div className="tw-runtime-bubble">
          <span className={`tw-runtime-state tw-runtime-state--${state.tone}`}>{state.label}</span>
          {live && queue?.startedAt && <time dateTime={queue.startedAt}>
            {zh ? '开始于 ' : 'Since '}{new Date(queue.startedAt).toLocaleTimeString(locale)}</time>}
          {live && Boolean(queue?.queuedEnvelopeIds.length) && <small>
            {zh ? `${queue!.queuedEnvelopeIds.length} 封等候处理` : `${queue!.queuedEnvelopeIds.length} envelopes queued`}</small>}
        </div>
        <details className="tw-inspector__technical">
          <summary>{zh ? '运行配置与标识' : 'Configuration and IDs'}</summary>
          <div>{zh ? '节点 ID' : 'Node ID'} <code>{node.id}</code></div>
          {live && queue?.envelopeId && <div>{zh ? '信封 ID' : 'Envelope ID'} <code>{queue.envelopeId}</code></div>}
          {live && queue?.activationId && <div>{zh ? '处理轮次' : 'Activation'} <code>{queue.activationId}</code></div>}
          <pre><BoundedText text={JSON.stringify(node.config, null, 2)} /></pre>
        </details>
      </section>
      <section className="tw-inspector__content">
        {hasDeliveries && <FinalDeliveries run={run} english={!zh} refreshKey={run.status} />}
        {body && <>
          <h4>{zh ? '当前信封' : 'Current envelope'}{source && source !== node.label && <small>{zh ? `来自 ${source}` : `From ${source}`}</small>}</h4>
          <EnvelopeContents value={body} id={`${run.executionId}:${queue?.activationId ?? node.id}`} zh={zh} />
        </>}
        {strictCurrent && <>
          <h4>{zh ? '当前信封' : 'Current envelopes'}</h4>
          <Intake batch={strictCurrent} run={run} zh={zh} />
        </>}
        {draft && <>
          <h4>{zh ? '待交接草稿' : 'Outgoing draft'}</h4>
          {draft.entries.length === 0 && <p className="tw-runtime-muted">{zh ? '还没有添加条目。' : 'No entries added yet.'}</p>}
          {draft.entries.map(entry => <div className="tw-runtime-bubble" key={entry.id}>
            <EnvelopeContents value={{ content: entry.text, truncated: entry.truncated }}
              id={`${run.executionId}:draft:${status?.runId ?? node.id}:${entry.id}`} zh={zh} />
          </div>)}
          {draft.totalEntries > draft.entries.length && <p className="tw-runtime-muted">{zh
            ? `另有 ${draft.totalEntries - draft.entries.length} 条草稿。`
            : `${draft.totalEntries - draft.entries.length} more draft entries.`}</p>}
        </>}
        {showPast && <>
          <h4>{zh ? '过往信封' : 'Past envelopes'}</h4>
          {strictPrevious ? <Intake batch={strictPrevious} run={run} zh={zh} />
            : <RuntimeEnvelopeHistory run={run} nodeId={node.id} live={live} transfers={transfers} zh={zh} />}
        </>}
        {node.type === 'note' && node.memo && <div className="tw-runtime-bubble">
          <EnvelopeContents value={{ content: node.memo }} id={node.id} zh={zh} />
        </div>}
        {!hasDeliveries && !body && !strictCurrent && !draft && !showPast && node.type !== 'note' && <p className="tw-runtime-muted">
          {node.type === 'output' ? (zh ? '出口还没有保存交付内容。' : 'No saved delivery at this output yet.')
            : (zh ? '此节点当前没有可查看的信封正文。' : 'This node has no envelope content to display.')}</p>}
      </section>
    </div>
  </aside>;
}

function Intake({ batch, run, zh }: { batch: EnvelopeBatchPreview; run: WorkflowRun; zh: boolean }) {
  return <div className="tw-envelope-history">
    {batch.items.map((item, index) => {
      const key = `${run.executionId}:${item.source}:${item.timestamp}:${index}`;
      const label = run.graph.nodes.find(node => node.id === item.source)?.label ?? item.source;
      return <div className="tw-runtime-bubble" key={key}>
        <span className="tw-runtime-muted">{label}</span>
        <EnvelopeContents value={item} id={key} zh={zh} />
      </div>;
    })}
    {batch.total > batch.items.length && <p className="tw-runtime-muted">{zh
      ? `另有 ${batch.total - batch.items.length} 封。` : `${batch.total - batch.items.length} more envelopes.`}</p>}
  </div>;
}
