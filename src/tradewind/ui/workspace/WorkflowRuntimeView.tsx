import { useState } from 'react';
import { WorkflowRuntimeCanvas } from './WorkflowRuntimeCanvas';
import { RuntimeNodeDetails } from './RuntimeNodeDetails';
import { useLocale } from '../../../i18n/LocaleContext';
import type { WorkflowRun } from './records/records-client';
import type { WorkflowNodeStatus } from '../hooks/useWorkflowNodeStatus';
import type { HandoffState, StrictNodeEnvelopes } from '../../types/handoff';
import { RuntimeActivityDock } from './RuntimeActivityDock';
import type { ExecutionPhase } from '../hooks/execution-phase';
import type { WorkflowViewportMemory } from '../canvas/WorkflowInitialViewport';
import './runtime-view.css';

interface Props {
  run?: WorkflowRun; loading: boolean; error?: string; nodes: Record<string, WorkflowNodeStatus>;
  live: boolean; onRecords: () => void; onLatest?: () => void;
  handoff?: HandoffState; phase?: ExecutionPhase; viewports?: WorkflowViewportMemory;
  strictEnvelopes?: Record<string, StrictNodeEnvelopes>;
  initialNodeId?: string;
}

export function WorkflowRuntimeView({ run, loading, error, ...props }: Props) {
  const { locale } = useLocale();
  const zh = locale === 'zh-CN';
  if (!run) return <div className="tw-workspace-empty" role={error ? 'alert' : 'status'}>
    <p>{error ?? (loading ? (zh ? '正在读取本次运行…' : 'Loading run…') : (zh ? '还没有选中的运行' : 'No run selected'))}</p>
    {!loading && <button type="button" onClick={props.onRecords}>{zh ? '查看运行记录' : 'Browse run records'}</button>}
  </div>;
  return <RunCanvas key={`${run.executionId}:${props.initialNodeId ?? ''}`} run={run} error={error} {...props} />;
}

function RunCanvas({ run, error, nodes, live, phase, viewports, onRecords, onLatest, handoff, strictEnvelopes, initialNodeId }:
  Omit<Props, 'run' | 'loading'> & { run: WorkflowRun }) {
  const { locale } = useLocale();
  const zh = locale === 'zh-CN';
  const [selectedId, setSelectedId] = useState<string | null>(initialNodeId ?? null);
  const [envelopeId, setEnvelopeId] = useState<string | null>(null);
  const selected = run.graph.nodes.find(node => node.id === selectedId);
  const label = (id: string) => run.graph.nodes.find(node => node.id === id)?.label ?? id;
  const runState = phase ?? runPhase(run.status);
  return <div className="tw-runtime-view">
    <div className="tw-runtime-view__caption">
      <time dateTime={run.startTime}>{new Date(run.startTime).toLocaleString(locale)}</time>
      {onLatest && <button type="button" className="work-control" onClick={onLatest}>{zh ? '回到最新运行' : 'Latest run'}</button>}
      <button type="button" className="work-control" onClick={onRecords}>{zh ? '运行记录' : 'Run records'} ↗</button>
    </div>
    {error && <div className="tw-page__error" role="alert">{error}</div>}
    {handoff && <div className="tw-runtime-envelope-bar" aria-label={zh ? '信封' : 'Envelopes'}>
      {handoff.envelopes?.map((item, index) => <button key={item.envelopeId} type="button"
        aria-pressed={item.envelopeId === envelopeId}
        onClick={() => setEnvelopeId(previous => previous === item.envelopeId ? null : item.envelopeId)}>
        E{index + 1} · {label(item.entryNodeId)}{item.completed ? ' ✓' : ''}</button>)}
      <span>{zh ? '已交付' : 'Delivered'} {handoff.completedRoots}/{handoff.totalRoots}</span>
    </div>}
    <div className="tw-runtime-view__surface">
      <WorkflowRuntimeCanvas run={run} nodes={nodes} live={live} phase={runState} viewports={viewports}
        selectedId={selectedId} onSelect={setSelectedId} handoff={handoff} envelopeId={envelopeId} />
    </div>
    <RuntimeActivityDock run={run} phase={runState} nodes={nodes} live={live} handoff={handoff}
      envelopeId={envelopeId} selectedId={selectedId} onSelect={setSelectedId}>
      {selected && <RuntimeNodeDetails key={selected.id} node={selected} run={run}
        status={nodes[selected.id]} live={live} handoff={handoff} strictEnvelopes={strictEnvelopes?.[selected.id]}
        onClose={() => setSelectedId(null)} />}
    </RuntimeActivityDock>
  </div>;
}

function runPhase(status: WorkflowRun['status']): ExecutionPhase {
  return { running: 'running', completed: 'completed', failed: 'failed',
    aborted: 'stopped', crashed: 'interrupted' }[status] as ExecutionPhase;
}
