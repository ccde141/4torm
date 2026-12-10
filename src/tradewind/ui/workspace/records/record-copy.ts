import type { WorkflowRunEvent, WorkflowRunSummary } from './records-client';

export function recordWords(english: boolean) {
  return english ? {
    title: 'Workflow run records', refresh: 'Refresh', loading: 'Loading records…',
    noRuns: 'No saved execution records yet.', choose: 'Select an execution to view its events.',
    noEvents: 'No events in this page.', run: 'Execution',
    started: 'Started', ended: 'Ended', duration: 'Duration', executionId: 'Execution ID',
    open: 'Open run graph', opening: 'Opening…',
    before: 'Previous', after: 'Next', eventType: 'Event type',
    since: 'From', until: 'To', filter: 'Apply', invalidTime: 'The end must follow the start.',
    noPayload: 'No additional event details.',
    fragment: 'Content segment', moreScan: 'More events remain; continue to the next page.',
    partial: 'The latest event is still being saved. Refresh to read it.',
    timeline: 'Run timeline', handoffs: 'Envelope handoffs', keyEvents: 'Key events',
    showAllEvents: 'All events', allEventTypes: 'Any event type', eventFilters: 'Filters',
    customEventType: 'Filter by event code', eventTypeCode: 'Event code',
    rawEvent: 'View raw event', rawEventType: 'Event type', rawEventNode: 'Node ID',
    readEnvelope: 'Read envelope', missingEnvelope: 'Envelope text was not saved.',
    truncatedEnvelope: 'Preview of the saved envelope text.',
    previewEmptyEnvelope: 'This envelope has no text.', handoffTracking: 'Sent at',
    copyFragment: 'Copy this segment', copied: 'Copied', copyError: 'Could not copy this segment.',
  } : {
    title: '本工作流运行记录', refresh: '刷新', loading: '正在读取记录…',
    noRuns: '还没有已保存的运行记录。', choose: '选择一次运行，查看它的事件记录。',
    noEvents: '本页没有符合条件的事件。', run: '执行',
    started: '开始', ended: '结束', duration: '用时', executionId: '执行 ID',
    open: '打开运行图', opening: '正在打开…',
    before: '上一页', after: '下一页', eventType: '事件类型',
    since: '起始时间', until: '结束时间', filter: '筛选', invalidTime: '结束时间应晚于起始时间。',
    noPayload: '这条事件没有额外正文。',
    fragment: '正文分段', moreScan: '还有事件未扫描，可继续查看下一页。',
    partial: '最新事件尚在保存，刷新后可继续查看。',
    timeline: '运行时间线', handoffs: '信封交接', keyEvents: '关键事件',
    showAllEvents: '全部事件', allEventTypes: '不限类型', eventFilters: '筛选条件',
    customEventType: '按事件代码筛选', eventTypeCode: '事件代码',
    rawEvent: '查看原始事件', rawEventType: '事件类型', rawEventNode: '节点 ID',
    readEnvelope: '阅读信封', missingEnvelope: '这条记录未保存信封正文。',
    truncatedEnvelope: '这里只显示已保存的信封正文片段。',
    previewEmptyEnvelope: '信封正文为空。', handoffTracking: '发出时间',
    copyFragment: '复制本段', copied: '已复制', copyError: '无法复制本段。',
  };
}

export function statusLabel(status: WorkflowRunSummary['status'], english: boolean) {
  const labels = { running: ['运行中', 'Running'], completed: ['已完成', 'Completed'],
    failed: ['失败', 'Failed'], aborted: ['已停止', 'Stopped'], crashed: ['异常中断', 'Interrupted'] };
  return labels[status][english ? 1 : 0];
}

export function runDuration(run: Pick<WorkflowRunSummary, 'startTime' | 'endTime'>, english: boolean) {
  if (!run.endTime) return undefined;
  const elapsed = Date.parse(run.endTime) - Date.parse(run.startTime);
  if (!Number.isFinite(elapsed) || elapsed < 0) return undefined;
  const seconds = Math.floor(elapsed / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return [hours && `${hours}${english ? 'h' : ' 小时'}`,
    minutes && `${minutes}${english ? 'm' : ' 分'}`,
    `${seconds % 60}${english ? 's' : ' 秒'}`].filter(Boolean).join(' ');
}

type EventTone = 'working' | 'attention' | 'success' | 'error' | 'idle';
type EventDisplay = readonly [zh: string, en: string, tone: EventTone];

const EVENT_DISPLAY: Readonly<Record<string, EventDisplay>> = {
  'node-activate': ['节点启动', 'Node started', 'working'],
  'work-done': ['节点工作完成', 'Node work completed', 'success'],
  handoff: ['交接记录', 'Handoff recorded', 'idle'],
  'handoff-sent': ['已发送', 'Sent', 'working'],
  'handoff-received': ['已接收', 'Received', 'success'],
  'envelope-completed': ['信封已交付', 'Envelope delivered', 'success'],
  'activation-started': ['开始处理信封', 'Started processing the envelope', 'working'],
  'activation-finished': ['本次处理结束', 'Finished this activation', 'idle'],
  'human-gate-arrive': ['等待人工确认', 'Waiting for human confirmation', 'attention'],
  'node-error': ['执行出错', 'Execution error', 'error'],
  'workflow-end': ['工作流结束', 'Workflow ended', 'idle'],
  'auto-anomaly': ['交接异常', 'Handoff exception', 'attention'],
  'delivery-delay': ['等待投递', 'Waiting to deliver', 'attention'],
  'lap-done': ['本轮完成', 'Iteration completed', 'success'],
  'loop-end': ['循环结束', 'Repeat run ended', 'idle'],
  'sub-agent-start': ['协作开始', 'Collaboration started', 'working'],
  'sub-agent-done': ['协作结束', 'Collaboration ended', 'idle'],
  'meeting-start': ['会议开始', 'Meeting started', 'working'],
  'meeting-speak': ['会议发言', 'Meeting response', 'idle'],
  'meeting-end': ['会议结束', 'Meeting ended', 'idle'],
  'agent-round-started': ['Agent 开始回复', 'Agent response started', 'working'],
  'agent-round-finished': ['Agent 回复结束', 'Agent response finished', 'idle'],
};

const OTHER_EVENT: EventDisplay = ['其他事件', 'Other event', 'idle'];

function eventDisplay(type: string): EventDisplay {
  return Object.hasOwn(EVENT_DISPLAY, type) ? EVENT_DISPLAY[type] : OTHER_EVENT;
}

export function eventLabel(type: string, english: boolean) {
  return eventDisplay(type)[english ? 1 : 0];
}

export const EVENT_TYPES = Object.keys(EVENT_DISPLAY);

export interface RunEventPresentation {
  title: string;
  tone: EventTone;
  node?: string;
  route?: string;
  message?: string;
}

type ArchivedNodeLabel = { id: string; label: string };

export function presentRunEvent(
  event: WorkflowRunEvent, nodes: readonly ArchivedNodeLabel[], english: boolean,
): RunEventPresentation {
  const [zh, en, tone] = eventDisplay(event.eventTypeId);
  const label = (id?: string) => nodes.find(node => node.id === id)?.label.trim() || undefined;
  const preview = previewObject(event.preview);
  const fromId = event.source ?? previewField(preview, 'source');
  const toId = event.target ?? previewField(preview, 'target');
  const from = label(fromId ?? (event.eventTypeId === 'handoff-sent' ? event.nodeId : undefined));
  const to = label(toId ?? (event.eventTypeId === 'handoff-received' ? event.nodeId : undefined));
  const route = from && to ? `${from} → ${to}` : undefined;
  // The legacy strict-mode send event may only record an event type in its target field.
  // Missing or unrecognized route data stays missing instead of being inferred from graph edges.
  const node = label(event.nodeId);
  const message = event.message ?? previewField(preview, 'message') ?? plainPreview(event.preview);
  return { title: english ? en : zh, tone, node, route, message: message ? envelopeTextPreview(message) : undefined };
}

export function envelopeTextPreview(content: string): string | undefined {
  let fence: string | undefined;
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    const marker = line.match(/^(`{3,}|~{3,})/)?.[0];
    if (fence) {
      if (marker?.startsWith(fence) && !line.slice(marker.length).trim()) fence = undefined;
      continue;
    }
    if (marker) {
      fence = marker;
      continue;
    }
    if (!line || /^(?: {4}|\t)/.test(raw) || /^(?:[{}]|"[^"]*"\s*:|\[\s*(?:[[{"\d]|$)|\]$)/.test(line)) continue;
    const readable = line.replace(/^(?:#{1,6}|>|[-+*]|\d+[.)])\s+/, '');
    const characters = Array.from(readable);
    return characters.length > 140 ? `${characters.slice(0, 139).join('')}…` : readable;
  }
}

function previewObject(preview: string): Record<string, unknown> | undefined {
  if (!preview.trimStart().startsWith('{')) return undefined;
  try {
    const value: unknown = JSON.parse(preview);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch { /* The stored preview may end partway through its JSON payload. */ }
}

function previewField(preview: Record<string, unknown> | undefined, field: string) {
  const value = preview?.[field];
  return typeof value === 'string' ? value : undefined;
}

function plainPreview(preview: string) {
  const line = preview.trim();
  return line && !/^[[{"']/.test(line) ? line : undefined;
}
