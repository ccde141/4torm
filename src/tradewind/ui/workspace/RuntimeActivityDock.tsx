import type { ReactNode } from 'react';
import { useLocale } from '../../../i18n/LocaleContext';
import type { HandoffState } from '../../types/handoff';
import type { ExecutionPhase } from '../hooks/execution-phase';
import type { WorkflowNodeStatus } from '../hooks/useWorkflowNodeStatus';
import type { WorkflowRun } from './records/records-client';
import { runtimeNodeSummary } from './runtime-node-presentation';

const runStates = {
  idle: { zh: '就绪', en: 'Ready', tone: 'idle' },
  running: { zh: '运行中', en: 'Running', tone: 'working' },
  completed: { zh: '已完成', en: 'Completed', tone: 'success' },
  stopped: { zh: '已停止', en: 'Stopped', tone: 'idle' },
  failed: { zh: '运行失败', en: 'Run failed', tone: 'error' },
  interrupted: { zh: '异常中断', en: 'Interrupted', tone: 'attention' },
} satisfies Record<ExecutionPhase, { zh: string; en: string; tone: string }>;

interface Props {
  run: WorkflowRun;
  phase: ExecutionPhase;
  nodes: Record<string, WorkflowNodeStatus>;
  live: boolean;
  handoff?: HandoffState;
  envelopeId: string | null;
  selectedId: string | null;
  onSelect: (nodeId: string) => void;
  children?: ReactNode;
}

export function RuntimeActivityDock({ run, phase, nodes, live, handoff, envelopeId, selectedId, onSelect, children }: Props) {
  const { locale } = useLocale();
  const zh = locale === 'zh-CN';
  const state = runStates[phase];
  const activeNodes = live ? run.graph.nodes.filter(({ id }) =>
    nodes[id]?.humanGate?.waiting || nodes[id]?.paused || nodes[id]?.busy) : [];
  const focused = activeNodes.find(({ id }) => nodes[id].humanGate?.waiting)
    ?? activeNodes.find(({ id }) => nodes[id].paused) ?? activeNodes[0];
  const focusState = focused && runtimeNodeSummary(focused, nodes[focused.id], live, nodes[focused.id].envelopePending, zh);
  const label = (id: string) => run.graph.nodes.find(node => node.id === id)?.label ?? id;
  const recent = handoff?.lastHandoffs.filter(item => !envelopeId || item.envelopeId === envelopeId)
    .sort((first, second) => first.sentAt.localeCompare(second.sentAt)).slice(-3) ?? [];
  const output = phase === 'completed' && run.status === 'completed' && run.graph.nodes.find(node => node.type === 'output');

  return <div className="tw-runtime-dock">
    <div className="tw-runtime-overview glass-panel-backing">
      <div className="tw-runtime-overview__identity">
        <span className="tw-runtime-overview__status" data-work-tone={state.tone} role="status">{zh ? state.zh : state.en}</span>
        {!selectedId && !focused && <span className="tw-runtime-muted">
          {zh ? '选择节点查看状态与信封' : 'Select a node to view its status and envelopes'}
        </span>}
      </div>
      {focused && focusState && <button type="button" className="tw-runtime-overview__node"
        data-work-tone={focusState.tone === 'waiting' ? 'attention' : 'working'}
        aria-pressed={selectedId === focused.id} onClick={() => onSelect(focused.id)}>
        <span title={focused.label}>{focused.label}</span><small>{focusState.label}</small>
        <span aria-hidden="true">›</span>
      </button>}
      {activeNodes.length > 1 && <small className="tw-runtime-muted">
        {zh ? `另有 ${activeNodes.length - 1} 个活跃节点` : `${activeNodes.length - 1} other active nodes`}
      </small>}
      {!selectedId && output && <button type="button" className="tw-runtime-overview__delivery" onClick={() => onSelect(output.id)}>
        {zh ? '查看交付' : 'View delivery'} <span aria-hidden="true">›</span>
      </button>}
    </div>
    {children}
    {recent.length > 0 && <div className="tw-runtime-recent glass-panel-backing">
      <span className="tw-runtime-recent__label">{zh ? '最近交接' : 'Recent handoffs'}</span>
      <ol aria-label={zh ? '最近交接，按时间排序' : 'Recent handoffs, in time order'}>
        {recent.map(item => <li key={item.handoffId}>
          <button type="button" aria-pressed={selectedId === item.target} onClick={() => onSelect(item.target)}>
            <time dateTime={item.sentAt}>{new Date(item.sentAt).toLocaleTimeString(locale)}</time>
            <span className="tw-runtime-recent__route"><span>{label(item.source)}</span>
              <span className="tw-runtime-recent__direction">→</span><span>{label(item.target)}</span></span>
          </button>
        </li>)}
      </ol>
    </div>}
  </div>;
}
