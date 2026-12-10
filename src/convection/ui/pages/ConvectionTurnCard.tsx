import { Fragment, useId, useMemo, useState } from 'react';
import { toolOutputSummary } from '../../../engine/text-display/tool-output';
import ReasoningBlock from '../../../components/chat/ReasoningBlock';
import { renderTextWithCode } from '../../../engine/markdown';
import { formatTimestamp } from '../../../utils/time';
import AgentAvatar from '../../../components/agents/AgentAvatar';
import type { Agent } from '../../../types';
import './convection-turn-card.css';
import { useLocale } from '../../../i18n/LocaleContext';
import { CompactionHistory } from '../../../components/common/CompactionHistory';
import { isCompactionHistory } from '../../../components/common/compaction-history';
import type { ToolImageRef, ToolMediaScope } from '../../../engine/tool-media';
import ToolResultImages from '../../../components/common/ToolResultImages';
import { useProcessFade } from '../../../components/chat/useProcessFade';
import { ProcessScrollText } from '../../../components/chat/ProcessScrollText';
import { convectionSegments, type ConvectionCompactionBoundary } from './convection-compaction-segments';
import { StreamCaret, StreamGlyph } from '../../../components/common/StreamGlyph';
import ConvectionStreamFeedback from './ConvectionStreamFeedback';
import type { ConvectionStreamState } from './convection-stream-feedback';

export interface ConvectionToolStep {
  tool: string;
  args: Record<string, unknown>;
  result?: string;
  toolImages?: ToolImageRef[];
  status: 'pending' | 'running' | 'done' | 'error' | 'unresolved';
}

export interface ConvectionTurnMessage {
  recordId?: string;
  execution?: { status: 'running' | 'failed' | 'stopped'; message?: string };
  compactions?: ConvectionCompactionBoundary[];
  displayContent?: string;
  agentId?: string;
  speaker: string;
  content: string;
  streaming?: boolean;
  publicDeliveryUnconfirmed?: boolean;
  rawContent?: string;
  toolCalls?: ConvectionToolStep[];
  waitingInfo?: { phase: 'llm-waiting' | 'tool-exec'; elapsed: number };
  streamFeedback?: ConvectionStreamState;
  timestamp?: string;
  reasoning?: string;
}

interface ConvectionTurnProps {
  message: ConvectionTurnMessage;
  agent?: Agent;
  messageId: string;
  onEdit?: () => void;
  onDelete?: () => void;
  mediaScope?: ToolMediaScope;
  suppressWaiting?: boolean;
}

export default function ConvectionTurnCard(props: ConvectionTurnProps) {
  const segments = convectionSegments(props.message);
  return <>{segments.map(({ message, boundary }, index) => <Fragment key={boundary?.id ?? 'current'}>
    {(message.content.trim() || message.reasoning || message.toolCalls?.length || message.streaming || message.execution) &&
      <ConvectionTurnBubble {...props} message={message} messageId={`${props.messageId}-${index}`}
        archivedSegment={!!boundary} compacted={segments.length > 1} />}
    {boundary && <CompactionHistory content={`[历史压缩记录]\n${boundary.summary}`} handoff />}
  </Fragment>)}</>;
}

function ConvectionTurnBubble({ message, agent, messageId, onEdit, onDelete, mediaScope, suppressWaiting, archivedSegment, compacted }:
  ConvectionTurnProps & { archivedSegment: boolean; compacted: boolean }) {
  const { t } = useLocale();
  const tools = message.toolCalls || [];
  const waiting = message.waitingInfo;
  const text = message.content.trim();
  const system = !message.agentId && (message.speaker === '系统' || message.speaker === 'system');
  const feedback: ConvectionStreamState | undefined = !suppressWaiting && message.streaming
    ? message.streamFeedback ?? waiting ?? (!text ? { phase: message.reasoning ? 'reasoning' : 'llm-waiting' } : undefined) : undefined;

  if (system && isCompactionHistory(message.content)) {
    return <CompactionHistory content={message.content} handoff />;
  }

  const hasPreparation = Boolean(message.reasoning || tools.length || (feedback && feedback.phase !== 'model-output')
    || (message.streaming && !text && !suppressWaiting));
  const preparationLabel = t('convection.turn.preparationOwner', { agent: message.speaker });
  const answerLabel = system ? undefined
    : archivedSegment ? t('convection.turn.archivedFragment')
    : message.publicDeliveryUnconfirmed ? t('convection.turn.unconfirmedSpeech')
    : message.streaming || message.execution?.status === 'running' ? t('convection.turn.speechDraft')
    : message.execution ? t('convection.turn.unpublishedFragment')
    : hasPreparation || compacted ? t('convection.turn.publicSpeech') : undefined;

  return (
    <div className="chat__message chat__message--assistant convection-turn">
      <AgentAvatar agent={agent} className="chat__avatar" fallback={message.speaker.slice(0, 2)} />
      <div className="convection-turn__body" data-system={system || undefined}>
        <div className="conv__speaker-label">{system ? t('convection.page.system') : message.speaker}</div>
        {hasPreparation && <div className="convection-turn__preparation" role="group" aria-label={preparationLabel}>
          {!tools.length && <div className="convection-turn__section-label">{preparationLabel}</div>}
          {message.reasoning && <ReasoningBlock reasoning={message.reasoning}
            isStreaming={feedback?.phase === 'reasoning'} preview trackEdgeDistance />}
          {feedback && feedback.phase !== 'model-output' && <ConvectionStreamFeedback status={feedback} floating />}
          <ConvectionTurnProcess tools={tools} speaker={message.speaker} mediaScope={mediaScope} />
        </div>}
        {text && <div className={`chat__bubble convection-turn__answer${hasPreparation ? ' convection-turn__answer--separated' : ''}`}>
          {answerLabel && <div className="convection-turn__section-label">{answerLabel}</div>}
          {feedback?.phase === 'model-output' && <ConvectionStreamFeedback status={feedback} />}
          <div className="chat__content">{renderTextWithCode(text, messageId,
            <StreamCaret active={!!message.streaming && !suppressWaiting && (!feedback || feedback.phase === 'model-output')} />)}
          </div>
        </div>}
        {message.execution && message.execution.status !== 'running' && <div className="conv__waiting-hint" role="status">
          {message.execution.status === 'failed' ? t('chat.delegate.failed') : t('chat.execution.cancelled')}
          {message.execution.message && ` · ${message.execution.message}`}
        </div>}
        {(message.timestamp || (!archivedSegment && !message.streaming)) && <footer className="convection-turn__footer">
          {message.timestamp && <time className="chat__timestamp" dateTime={message.timestamp}
            title={formatTimestamp(message.timestamp, true)}>{formatTimestamp(message.timestamp)}</time>}
          {!archivedSegment && !message.streaming && onEdit && onDelete && <div className="chat__bubble-actions">
            <button className="chat__msg-action-btn" title={t('common.edit')} aria-label={t('chat.editMessage')} onClick={onEdit}>✏</button>
            <button className="chat__msg-action-btn chat__msg-action-btn--danger" title={t('common.delete')}
              aria-label={t('chat.deleteMessage')} onClick={onDelete}>🗑</button>
          </div>}
        </footer>}
      </div>
    </div>
  );
}

function ConvectionTurnProcess({ tools, speaker, mediaScope }: {
  tools: ConvectionToolStep[]; speaker: string; mediaScope?: ToolMediaScope;
}) {
  const { t, locale } = useLocale();
  const id = useId();
  const [open, setOpen] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const activeTool = tools.findLast(tool => tool.status === 'running' || tool.status === 'pending');
  const running = !!activeTool;
  const { viewport, content } = useProcessFade(!!tools.length && open, expanded, running, true);
  if (!tools.length) return null;
  const title = t('convection.turn.operationCount', { agent: speaker, count: tools.length });
  const failed = tools.filter(tool => tool.status === 'error').length;
  const state = failed ? t('chat.tool.failedCount', { count: failed })
    : running ? t('convection.turn.preparing') : t('chat.tool.completed');
  return <section className="convection-turn__process">
    <div className="convection-turn__process-toolbar">
      <button type="button" className="convection-turn__process-summary" aria-expanded={open}
        aria-controls={id} onClick={() => setOpen(value => !value)}>
        <span className="convection-turn__process-arrow" aria-hidden="true">▶</span>
        <svg className="convection-turn__process-icon" width="14" height="14" viewBox="0 0 24 24"
          fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="2" y="2" width="7" height="6" rx="1" /><rect x="15" y="2" width="7" height="6" rx="1" />
          <rect x="8.5" y="16" width="7" height="6" rx="1" /><path d="M5.5 8v4h13V8M12 12v4" />
        </svg>
        <span className="convection-turn__process-title">{title}</span>
        <span className="convection-turn__process-state">{state}</span>
        {activeTool && <span className="thinking-card__tool-spinner" aria-hidden="true"><StreamGlyph kind="tool" tool={activeTool.tool} /></span>}
      </button>
      {open && <button type="button" className="convection-turn__process-height" aria-controls={id}
        aria-pressed={expanded} onClick={() => setExpanded(value => !value)}>{expanded
          ? (locale === 'en-US' ? 'Limit height' : '限高预览')
          : (locale === 'en-US' ? 'Full height' : '完整高度')}</button>}
    </div>
    <div id={id} ref={viewport} hidden={!open} className={`convection-turn__process-body${expanded ? ' is-expanded' : ''} process-scroll-edges`}
      tabIndex={0} role="region" aria-label={title}>
      <div ref={content}>
        {tools.map((tool, index) => <ConvectionToolRow key={`${tool.tool}-${index}`} tool={tool} mediaScope={mediaScope} />)}
      </div>
    </div>
  </section>;
}

function ConvectionToolRow({ tool, mediaScope }: { tool: ConvectionToolStep; mediaScope?: ToolMediaScope }) {
  const { t, locale } = useLocale();
  const [expanded, setExpanded] = useState(tool.status === 'running' || tool.status === 'error');
  const running = tool.status === 'running' || tool.status === 'pending';
  const output = useMemo(() => toolOutputSummary(tool.result ?? '', true), [tool.result]);
  const resultSummary = output.lines > 1 ? t('convection.turn.outputLines', { count: output.lines }) : output.preview;
  const state = running ? t('chat.tool.runningShort') : tool.status === 'unresolved'
    ? (locale === 'en-US' ? 'Result unavailable' : '未收到结果')
    : tool.status === 'error' ? t('chat.delegate.failed') : resultSummary || t('chat.tool.completed');
  return (
    <div className={`convection-turn__tool convection-turn__tool--${tool.status}`}>
      <button type="button" className="convection-turn__tool-trigger" aria-expanded={expanded}
        onClick={() => setExpanded(value => !value)}>
        <span className={`convection-turn__tool-arrow${expanded ? ' convection-turn__tool-arrow--open' : ''}`}>▶</span>
        <code>{tool.tool}</code>
        <span className="convection-turn__tool-state">{state}</span>
        {running && <span className="thinking-card__tool-spinner" aria-hidden="true"><StreamGlyph kind="tool" tool={tool.tool} /></span>}
      </button>
      {expanded && <div className="convection-turn__tool-body">
        {Object.keys(tool.args).length > 0 && <ToolDetail label={t('chat.tool.params')} value={JSON.stringify(tool.args, null, 2)} />}
        {tool.result && <ToolDetail label={t('chat.tool.result')} value={tool.result} />}
      </div>}
      {mediaScope && !!tool.toolImages?.length && <ToolResultImages images={tool.toolImages} scope={mediaScope} />}
    </div>
  );
}

function ToolDetail({ label, value }: { label: string; value: string }) {
  return <section className="convection-turn__tool-detail">
    <div>{label}</div>
    <ProcessScrollText label={label} text={value} maxHeight={200} surfaceClassName="convection-turn__tool-detail-surface" />
  </section>;
}
