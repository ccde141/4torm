import { Fragment, useId, useMemo, useState, type ReactNode } from 'react';
import type { Agent, ChatActivity, ChatMessage, TeamActivity, ToolStep } from '../../types';
import { teamActivityKey } from '../../engine/chat/activity-sequence';
import { executionSegments, type ExecutionBoundary, type ExecutionSegment } from '../../engine/chat/execution-segments';
import { useLocale } from '../../i18n/LocaleContext';
import { formatTimestamp } from '../../utils/time';
import AgentAvatar from '../agents/AgentAvatar';
import BoundedMessageText from './BoundedMessageText';
import { useProcessFade } from './useProcessFade';
import { FoldBody } from '../common/ControlPrimitives';
import BoundedText from '../../engine/text-display/BoundedText';
import { compactionHistoryContent } from '../common/compaction-history';
import { worklogRunStart, worklogWindow } from './worklog-window';
import WorklogPager from './WorklogPager';
import { MonsoonTeamActivity } from './MonsoonTeamActivity';
import { useMonsoonStreamParts } from './useMonsoonStreamParts';
import { TextLeafContext } from '../../engine/text-display/TextLeaf';
import { StreamInkText } from '../common/StreamInkText';
import { StreamCaret, StreamGlyph } from '../common/StreamGlyph';
import './monsoon-reading-rail.css';
import './monsoon-activity.css';

interface Props {
  message: ChatMessage;
  agent?: Agent | null;
  renderTools(steps: ToolStep[], offset: number): ReactNode;
  renderCollaboration?(step: ToolStep, index: number): ReactNode;
  renderTeamActivity?(event: TeamActivity): ReactNode;
  actions?: ReactNode;
  streaming?: boolean;
  reasoning?: ReactNode;
  renderReasoning?(start: number, end: number, streaming: boolean): ReactNode;
  notice?: ReactNode;
  renderHumanInput?(inputId: string): ReactNode;
  compactionMarkers?: ChatMessage[];
}

export default function MonsoonActivitySequence({ message, agent, renderTools, renderCollaboration, actions,
  streaming = false, reasoning, renderReasoning, notice, compactionMarkers, renderHumanInput, renderTeamActivity }: Props) {
  const { t } = useLocale();
  const { segments, answer } = useMemo(() => executionSegments(message, compactionMarkers), [message, compactionMarkers]);
  const displayed = segments.map((segment, index) => {
    const latest = index === segments.length - 1;
    const teamRows = new Map<TeamActivity, ReactNode>();
    const work = renderTeamActivity ? segment.work.filter(item => {
      if (item.kind !== 'team') return true;
      const row = renderTeamActivity(item.event);
      if (row === null) return false;
      teamRows.set(item.event, row);
      return true;
    }) : segment.work;
    const thought = renderReasoning
      ? renderReasoning(segment.reasoningStart, segment.reasoningEnd, streaming && latest)
      : index === 0 ? reasoning : undefined;
    const text = latest ? answer : segment.answer;
    const timestamp = segmentTimestamp(message, segment, segments[index + 1]);
    const awaitingContinuation = latest && streaming && !!segment.boundary;
    return { segment: { ...segment, work }, teamRows, latest, thought, text, timestamp,
      visible: !!(work.length || thought || text || awaitingContinuation || (latest && (notice || message.streamStopped))) };
  });
  const lastVisible = displayed.findLastIndex(item => item.visible);
  const liveSegment = displayed.at(-1);
  // A terminal packet may append text and clear the streaming flag in the same commit.
  const [streamedMessage, setStreamedMessage] = useState(streaming ? message.id : null);
  if (streaming && streamedMessage !== message.id) setStreamedMessage(message.id);
  const liveContent = useMonsoonStreamParts(message, streaming, liveSegment?.visible ? liveSegment.segment.id : undefined);
  return <>{displayed.map(({ segment, teamRows, latest, thought, visible, text, timestamp }, index) => <Fragment key={segment.id}>
    {segment.boundary && <CompactionBoundary boundary={segment.boundary} runId={message.inputRunId}
      marker={compactionMarkers?.find(marker => marker.id === segment.boundary?.markerId)} />}
    {segment.humanInput && renderHumanInput?.(segment.humanInput.inputId)}
    {visible && <div className="chat__message chat__message--assistant monsoon-turn" data-execution-segment={segment.id}
      data-monsoon-reply-run={message.inputRunId}>
      <AgentAvatar agent={agent} className="chat__avatar" fallback="AI" />
      <div className="monsoon-turn__content" ref={latest ? liveContent : undefined}>
        {latest && notice}
        <TextLeafContext.Provider value={latest && streamedMessage === message.id ? StreamInkText : null}>
          {thought}
        </TextLeafContext.Provider>
        {latest && message.streamStopped && !segment.work.length
          && <div role="status" className="monsoon-turn__phase">{t('chat.page.turnStopped')}</div>}
        <SegmentWork message={message} segment={segment} streaming={streaming && latest} answer={text}
          fadeAdditions={latest && streamedMessage === message.id}
          renderTools={renderTools} renderCollaboration={renderCollaboration} teamRows={teamRows} />
        {(timestamp || (index === lastVisible && actions)) && <div className="monsoon-turn__footer">
          {timestamp && <div className="chat__timestamp" title={formatTimestamp(timestamp, true)}>{formatTimestamp(timestamp)}</div>}
          {index === lastVisible && actions && <div className="chat__bubble-actions">{actions}</div>}
        </div>}
      </div>
    </div>}
  </Fragment>)}</>;
}

function RailSection({ children }: { children: ReactNode }) {
  return <><span className="monsoon-turn__separator" aria-hidden="true" />{children}</>;
}

function ProseBubble({ text, id, answer = false, fadeAdditions, writing }: {
  text: string; id: string; answer?: boolean; fadeAdditions: boolean; writing?: boolean;
}) {
  return <div className={`chat__bubble stmsg-answer ${answer ? 'monsoon-turn__answer' : 'monsoon-turn__prose'}`}>
    <BoundedMessageText text={text} id={id} ink={fadeAdditions ? StreamInkText : undefined}
      tail={answer ? <StreamCaret active={fadeAdditions && writing === true} /> : undefined} />
  </div>;
}

type WorkBlock =
  | { kind: 'prose'; index: number; text: string; answer?: boolean }
  | { kind: 'team'; event: TeamActivity }
  | { kind: 'collaboration'; toolIndex: number; content: ReactNode }
  | { kind: 'worklog'; index: number; items: ChatActivity[] };

/** Keep proven dispatches visible independently of the surrounding tool fold. */
function segmentWorkBlocks(work: ChatActivity[], tools: ToolStep[] | undefined,
  renderCollaboration: Props['renderCollaboration']): WorkBlock[] {
  const blocks: WorkBlock[] = [];
  let start = 0;
  const addWorklog = (end: number) => {
    while (start < end) {
      const opening = work[start];
      if (opening.kind !== 'text') break;
      blocks.push({ kind: 'prose', index: start, text: opening.content });
      start++;
    }
    if (start < end) blocks.push({ kind: 'worklog', index: start, items: work.slice(start, end) });
  };
  work.forEach((item, index) => {
    let dispatch: WorkBlock | undefined;
    if (item.kind === 'team' && item.event.stage === 'dispatched') {
      dispatch = { kind: 'team', event: item.event };
    } else if (item.kind === 'tool' && renderCollaboration && tools?.[item.index]) {
      const content = renderCollaboration(tools[item.index], item.index);
      if (content) dispatch = { kind: 'collaboration', toolIndex: item.index, content };
    }
    if (!dispatch) return;
    addWorklog(index);
    blocks.push(dispatch);
    start = index + 1;
  });
  addWorklog(work.length);
  return blocks;
}

function SegmentWork({ message, segment, streaming, answer, renderTools, renderCollaboration, teamRows, fadeAdditions }: Pick<Props,
  'message' | 'renderTools' | 'renderCollaboration'> & {
    segment: ExecutionSegment; streaming: boolean; answer?: string; teamRows: ReadonlyMap<TeamActivity, ReactNode>; fadeAdditions: boolean;
  }) {
  const blocks = segmentWorkBlocks(segment.work, message.toolSteps, renderCollaboration);
  if (!blocks.length && streaming && segment.boundary) blocks.push({ kind: 'worklog', index: 0, items: [] });
  const lastWork = blocks.at(-1);
  // A tool after an opening answer promotes that same text to prose. Preserve its DOM and selection.
  if (answer) blocks.push({ kind: 'prose', index: segment.work.length, text: answer, answer: true });
  return <>{blocks.map(block => {
    switch (block.kind) {
      case 'prose':
        return <RailSection key={`prose-${block.index}`}>
          <ProseBubble text={block.text} id={`${segment.id}-prose-${block.index}`} answer={block.answer} fadeAdditions={fadeAdditions}
            writing={streaming && block.answer && message.streamingPhase === 'model-output'} />
        </RailSection>;
      case 'team':
        return <RailSection key={teamActivityKey(block.event)}>
          {teamRows.get(block.event) ?? <MonsoonTeamActivity event={block.event} />}
        </RailSection>;
      case 'collaboration':
        return <RailSection key={`dispatch-${block.toolIndex}`}>
          <div className="monsoon-turn__dispatch">{block.content}</div>
        </RailSection>;
      case 'worklog':
        return <RailSection key={`worklog-${block.index}`}>
          <TurnWorklog message={message} work={block.items} continued={segment.continued} fadeAdditions={fadeAdditions}
            toolOffset={segment.toolOffset} streaming={streaming && block === lastWork}
            renderTools={renderTools} teamRows={teamRows} />
        </RailSection>;
    }
  })}</>;
}

function segmentTimestamp(message: ChatMessage, segment: ExecutionSegment, next?: ExecutionSegment): string {
  const end = next?.boundary?.timestamp ?? next?.humanInput?.timestamp ?? message.timestamp;
  const start = segment.boundary?.timestamp ?? segment.humanInput?.timestamp;
  return start && (!end || Date.parse(end) < Date.parse(start)) ? start : end;
}

function TurnWorklog({ message, work, streaming, renderTools, continued, toolOffset, teamRows, fadeAdditions }: Pick<Props,
  'message' | 'renderTools'> & {
  work: ChatActivity[]; streaming: boolean; continued: boolean; toolOffset: number; fadeAdditions: boolean;
  teamRows: ReadonlyMap<TeamActivity, ReactNode>;
}) {
  const { locale, t } = useLocale();
  const english = locale === 'en-US';
  const id = useId();
  const steps = work.flatMap(item => item.kind === 'tool' && message.toolSteps?.[item.index]
    ? [message.toolSteps[item.index]] : []);
  const failed = steps.filter(step => step.status === 'error').length;
  const pending = steps.findLast(step => step.status === 'running' || step.status === 'pending');
  const [manualOpen, setManualOpen] = useState<boolean | null>(null);
  const open = manualOpen ?? (streaming && !message.streamStopped);
  const [expanded, setExpanded] = useState(false);
  const [selectedEnd, setSelectedEnd] = useState<number | null>(null);
  const page = worklogWindow(work, selectedEnd);
  const { viewport, content } = useProcessFade(open, expanded, streaming && page.followingLatest);
  const select = (end: number | null) => {
    setSelectedEnd(end);
    if (viewport.current) viewport.current.scrollTop = 0;
  };
  const state = continued ? (english ? 'Continued' : '已接续')
    : message.streamStopped ? (english ? 'Turn stopped' : '本轮已停止')
    : failed ? t('chat.tool.failedCount', { count: failed })
    : streaming ? (english ? 'In progress' : '进行中')
    : pending ? (english ? 'Unfinished' : '未完成') : t('chat.tool.completed');
  return <section className="monsoon-turn__worklog" data-tool-offset={toolOffset}>
    <div className="monsoon-turn__worklog-header">
      <button type="button" className="monsoon-turn__worklog-summary" aria-expanded={open}
        aria-controls={id} onClick={() => setManualOpen(!open)}>
        <span className="monsoon-turn__worklog-arrow" aria-hidden="true">▶</span>
        <svg className="monsoon-turn__worklog-icon" width="15" height="15" viewBox="0 0 24 24" fill="none"
          stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M14.5 6.5a4.5 4.5 0 0 0-6 6L3 18a2.1 2.1 0 0 0 3 3l5.5-5.5a4.5 4.5 0 0 0 6-6l-3 3-3-3z" />
        </svg>
        <span className="monsoon-turn__worklog-title">{english ? 'Execution process' : '执行过程'}
          {steps.length ? ` · ${t('chat.tool.operationCount', { count: steps.length })}` : ''}</span>
        <span className="monsoon-turn__worklog-state">{state}</span>
        {streaming && !message.streamStopped && <span className="thinking-card__tool-spinner">
          <StreamGlyph kind={pending ? 'tool' : 'waiting'} tool={pending?.tool} />
        </span>}
      </button>
      {open && <button type="button" className="monsoon-turn__worklog-toggle" aria-controls={id}
        aria-pressed={expanded} onClick={() => {
          setManualOpen(true);
          setExpanded(value => !value);
        }}>{expanded
          ? (english ? 'Limit height' : '限高预览') : (english ? 'Full height' : '完整高度')}</button>}
    </div>
    <FoldBody id={id} open={open}>
      <WorklogPager page={page} select={select} />
      <div ref={viewport} className={`monsoon-turn__worklog-body${expanded ? ' is-expanded' : ''}`} tabIndex={0}
        role="region" aria-label={english ? 'Execution process' : '执行过程'}>
        <div ref={content} className="monsoon-turn__worklog-content">
          <WorklogItems sequence={page.items} message={message} renderTools={renderTools} fadeAdditions={fadeAdditions}
            toolOffset={toolOffset} activityOffset={page.start} teamRows={teamRows}
            firstToolAnchor={worklogRunStart(work, page.start, item => item.kind === 'tool')} />
        </div>
      </div>
    </FoldBody>
  </section>;
}

function WorklogItems({ sequence, message, renderTools, toolOffset, activityOffset, firstToolAnchor, teamRows, fadeAdditions }: Pick<Props, 'message' | 'renderTools'> & {
  sequence: ChatActivity[]; toolOffset: number; activityOffset: number; firstToolAnchor: number; fadeAdditions: boolean;
  teamRows: ReadonlyMap<TeamActivity, ReactNode>;
}) {
  const nodes: ReactNode[] = [];
  for (let index = 0; index < sequence.length; index++) {
    const item = sequence[index];
    if (item.kind === 'tool') {
      const start = index;
      const steps: ToolStep[] = [];
      while (sequence[index]?.kind === 'tool') {
        const entry = sequence[index];
        if (entry.kind === 'tool' && message.toolSteps?.[entry.index]) steps.push(message.toolSteps[entry.index]);
        index++;
      }
      index--;
      if (steps.length) nodes.push(<div className="monsoon-turn__tools" key={`tools-${start === 0 ? firstToolAnchor : activityOffset + start}`}
        data-tool-start={item.index - toolOffset + 1}>
        {renderTools(steps, item.index)}</div>);
    } else if (item.kind === 'team') {
      nodes.push(<Fragment key={teamActivityKey(item.event)}>
        {teamRows.get(item.event) ?? <MonsoonTeamActivity event={item.event} />}
      </Fragment>);
    } else if (item.kind === 'text' && item.content.trim()) {
      nodes.push(<div key={`text-${activityOffset + index}`} className="monsoon-turn__note">
        <BoundedMessageText text={item.content} id={`${message.id}-note-${activityOffset + index}`}
          ink={fadeAdditions ? StreamInkText : undefined} />
      </div>);
    }
  }
  return <>{nodes}</>;
}

function CompactionBoundary({ boundary, marker, runId }: { boundary: ExecutionBoundary; marker?: ChatMessage; runId?: string }) {
  const { locale } = useLocale();
  const english = locale === 'en-US';
  const [open, setOpen] = useState(false);
  const id = useId();
  return <div className="compaction-history monsoon-turn__compaction" data-marker-id={boundary.markerId} data-monsoon-reply-run={runId}>
    <div className="compaction-history__divider">
      <span className="compaction-history__line" aria-hidden="true" />
      {marker ? <button type="button" className="compaction-history__toggle" aria-expanded={open}
        aria-controls={id} onClick={() => setOpen(value => !value)}>
        {english ? 'Context compacted · View handoff' : '上下文已压缩 · 查看交接'}</button>
        : <span>{english ? 'Context compacted' : '上下文已压缩'}</span>}
      <span className="compaction-history__line" aria-hidden="true" />
    </div>
    {marker && open && <div id={id} className="compaction-history__body">
      <BoundedText text={compactionHistoryContent(marker.content)} />
    </div>}
  </div>;
}
