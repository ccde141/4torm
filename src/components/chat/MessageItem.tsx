/** 历史消息按引用跳过流式重渲；切会话时消息引用会更新。 */

import { memo, type ReactNode } from 'react';
import ReasoningBlock from './ReasoningBlock';
import ToolCallMessage from './ToolCallMessage';
import DelegateCard from './DelegateCard';
import AskCard from './AskCard';
import AutomationDraftCard from './AutomationDraftCard';
import WorkflowExecutionCard from './WorkflowExecutionCard';
import BoundedMessageText from './BoundedMessageText';
import { formatTimestamp } from '../../utils/time';
import type { ChatMessage, TeamActivity, ToolStep } from '../../types';
import ToolActivityList from './ToolActivityGroup';
import { MessageImages } from './MessageImages';
import AgentAvatar from '../agents/AgentAvatar';
import type { Agent } from '../../types';
import { useLocale } from '../../i18n/LocaleContext';
import type { AskStatus } from '../../engine/chat/ask-status';
import { CompactionNotice } from '../common/CompactionNotice';
import { CompactionHistory } from '../common/CompactionHistory';
import type { ToolMediaScope } from '../../engine/tool-media';
import MonsoonActivitySequence from './MonsoonActivitySequence';
import { ImageOmissionNotice } from './ImageOmissionNotice';

/** 流式与落定后的工具步骤共用渲染，保持原有顺序。 */
function renderToolStep(step: ToolStep, key: string, timestamp: string, stopped?: boolean, mediaScope?: ToolMediaScope,
  historical?: boolean) {
  const d = step.delegate;
  if (d) {
    return (
      <DelegateCard
        mediaScope={mediaScope}
        key={`del-${key}`}
        toolCall={{
          toolName: 'delegate', params: { task: d.task },
          status: d.status, result: d.summary, steps: d.steps,
        } as NonNullable<ChatMessage['toolCall']> & { steps?: typeof d.steps }}
        content={d.content}
      />
    );
  }
  if ((step.tool === 'create_automation' || step.tool === 'update_automation') && step.pendingAutomation) {
    return <AutomationDraftCard key={`automation-${key}`} pending={step.pendingAutomation} timestamp={formatTimestamp(timestamp)}
      toolRecord={{ params: step.args, result: step.result }} />;
  }
  if (step.tool === 'start_workflow' && step.workflowExecution) {
    return <WorkflowExecutionCard key={`workflow-${key}`} execution={step.workflowExecution} historical={historical} timestamp={formatTimestamp(timestamp)}
      toolRecord={{ params: step.args, result: step.result }} />;
  }
  return (
    <ToolCallMessage
      mediaScope={mediaScope}
      interrupted={stopped && (step.status === 'running' || step.status === 'pending')}
      key={`tool-${key}`}
      toolCall={{
        toolName: step.tool,
        params: step.args as Record<string, unknown>,
        result: step.result,
        toolImages: step.toolImages,
        status: step.status === 'done' ? 'success' : step.status === 'error' ? 'error' : 'pending',
        diff: step.diff,
        pendingAutomation: step.pendingAutomation,
      }}
    />
  );
}

export interface MessageItemProps {
  userNotice?: ReactNode;
  onReattachOmittedImages?: () => void;
  renderHumanInput?(inputId: string): ReactNode;
  renderCollaboration?(step: ToolStep, index: number): ReactNode;
  renderTeamActivity?(event: TeamActivity): ReactNode;
  compactionMarkers?: ChatMessage[];
  inlineCompaction?: boolean;
  msg: ChatMessage;
  agent: Agent | null;
  sessionId: string;
  /** 是否为正在流式输出的最后一条（= streaming && msg === messages[last]） */
  isStreaming: boolean;
  compacting?: boolean;
  isEditing: boolean;
  editContent: string;
  editError?: string;
  setEditContent: (s: string) => void;
  onSaveEdit: () => void;
  onCancelEdit: () => void;
  onStartEdit: (msg: ChatMessage) => void;
  onDeleteMessage: (id: string) => void;
  onAskReply: (msgId: string, answer: string) => void;
  askStatus?: AskStatus;
  askStatusDetail?: string;
  onAskCheck?: () => void;
}

function MessageItemInner({
  msg, agent, sessionId, isStreaming, compacting, isEditing, editContent, editError, setEditContent,
  onSaveEdit, onCancelEdit, onStartEdit, onDeleteMessage, onAskReply,
  askStatus, askStatusDetail, onAskCheck, userNotice, compactionMarkers, inlineCompaction, renderHumanInput,
  onReattachOmittedImages, renderCollaboration, renderTeamActivity,
}: MessageItemProps) {
  const { t } = useLocale();
  const steering = msg.role === 'user' && msg.inputHistoryState !== undefined;
  const messageClass = `chat__message chat__message--${msg.role}${steering ? ' chat__message--steering' : ''}`;
  const mediaScope: ToolMediaScope | undefined = agent?.id
    ? { feature: 'monsoon', agentId: agent.id, sessionId } : undefined;
  if (isEditing) {
    return (
      <div className={messageClass}>
        {msg.role === 'assistant'
          ? <AgentAvatar agent={agent} className="chat__avatar" fallback="AI" />
          : <div className="chat__avatar">{msg.role === 'user' ? t('chat.you') : 'S'}</div>}
        <div className="chat__bubble chat__bubble--editing">
          <textarea className="chat__edit-textarea" value={editContent} onChange={e => setEditContent(e.target.value)}
            onKeyDown={e => { if (e.key === 'Escape') onCancelEdit(); if (e.key === 'Enter' && e.ctrlKey) onSaveEdit(); }}
            rows={3} autoFocus />
          {editError && <div className="chat__human-input-error" role="alert">{editError}</div>}
          <div className="chat__edit-actions">
            <button onClick={onSaveEdit}>{t('common.save')}</button>
            <button onClick={onCancelEdit}>{t('common.cancel')}</button>
          </div>
          {msg.timestamp && <div className="chat__timestamp" title={formatTimestamp(msg.timestamp, true)}>{formatTimestamp(msg.timestamp)}</div>}
        </div>
      </div>
    );
  }

  if (msg.type === 'compact-marker') {
    if (inlineCompaction) return null;
    return (
      <>
        <CompactionNotice message={msg.compactionNotice ?? ''} />
        <CompactionHistory content={msg.content} handoff />
      </>
    );
  }

  if (msg.toolCall) {
    const { toolName, params, result, status } = msg.toolCall;
    const actions = <button type="button" className="chat__msg-action-btn chat__msg-action-btn--danger"
      title={t('common.delete')} aria-label={t('chat.deleteMessage')} onClick={() => onDeleteMessage(msg.id)}>🗑</button>;
    const collaboration = renderCollaboration?.({
      tool: toolName, args: params, result, status: status === 'success' ? 'done' : status,
    }, 0);
    if (collaboration) return <div className="chat__message chat__message--assistant monsoon-turn">
      <AgentAvatar agent={agent} className="chat__avatar" fallback="AI" />
      <div className="monsoon-turn__content">
        {collaboration}
        <footer className="monsoon-turn__footer"><div className="chat__bubble-actions">{actions}</div></footer>
      </div>
    </div>;
    // 潮汐任务信息卡（create/update 成功时带 pendingAutomation；失败则退回普通工具卡）
    if ((msg.toolCall.toolName === 'create_automation' || msg.toolCall.toolName === 'update_automation') && msg.toolCall.pendingAutomation) {
      return <AutomationDraftCard pending={msg.toolCall.pendingAutomation} timestamp={formatTimestamp(msg.timestamp)} toolRecord={msg.toolCall} />;
    }
    if (msg.toolCall.toolName === 'start_workflow' && msg.toolCall.workflowExecution) {
      return <WorkflowExecutionCard execution={msg.toolCall.workflowExecution} historical={msg.branchHistory} timestamp={formatTimestamp(msg.timestamp)} toolRecord={msg.toolCall} />;
    }
    return msg.toolCall.toolName === 'delegate' ? (
      <DelegateCard
        mediaScope={mediaScope}
        toolCall={msg.toolCall}
        content={msg.content}
        timestamp={msg.timestamp}
        actions={actions}
      />
    ) : (
      <ToolCallMessage
        mediaScope={mediaScope}
        toolCall={msg.toolCall}
        timestamp={msg.timestamp}
        actions={actions}
      />
    );
  }

  if (msg.ask) {
    return (
      <AskCard
        messageId={msg.id} sourceRunId={msg.ask.sourceRunId}
        historical={msg.branchHistory}
        question={msg.ask.question}
        options={msg.ask.options}
        answered={msg.ask.answered}
        reply={msg.ask.reply}
        onReply={(answer) => onAskReply(msg.id, answer)}
        status={askStatus}
        statusDetail={askStatusDetail}
        onCheck={onAskCheck}
      />
    );
  }

  if (msg.role === 'assistant') {
    const hasOutput = msg.activitySequence?.length || msg.content.trim() || msg.toolSteps?.length || msg.reasoningContent;
    if (isStreaming && compacting && !hasOutput) return null;
    const imageNotice = msg.imageOmission && <ImageOmissionNotice omission={msg.imageOmission}
      onReattach={onReattachOmittedImages} blocked={msg.contextOmitted && msg.imageOmission.included === 0} />;
    return <>
      <CompactionNotice message={msg.compactionNotice ?? ''} />
      <MonsoonActivitySequence message={msg} agent={agent} streaming={isStreaming} compactionMarkers={compactionMarkers}
        notice={imageNotice}
        renderHumanInput={renderHumanInput}
        renderCollaboration={renderCollaboration}
        renderTeamActivity={renderTeamActivity}
        renderReasoning={(start, end, active) => msg.reasoningContent && end > start && <ReasoningBlock
          reasoning={msg.reasoningContent.slice(start, end)}
            breaks={msg.reasoningBreaks?.filter(offset => offset > start && offset < end).map(offset => offset - start)}
            isStreaming={active && msg.streamingPhase === 'reasoning'} defaultOpen={active} preview />}
        renderTools={(steps, offset) => <ToolActivityList items={steps} stopped={msg.streamStopped} offset={offset} source={msg.toolSteps}
          renderItem={(step, index) => renderToolStep(step, `${msg.id}-${offset + index}`, msg.timestamp, msg.streamStopped, mediaScope, msg.branchHistory)} />}
        actions={!isStreaming ? <>
          <button className="chat__msg-action-btn" title={t('common.edit')} aria-label={t('chat.editMessage')} onClick={() => onStartEdit(msg)}>✏</button>
          <button className="chat__msg-action-btn chat__msg-action-btn--danger" title={t('common.delete')} aria-label={t('chat.deleteMessage')} onClick={() => onDeleteMessage(msg.id)}>🗑</button>
        </> : undefined} />
    </>;
  }

  // user / system 文本气泡
  return (
    <div className={messageClass}>
      <div className="chat__avatar">{msg.role === 'user' ? t('chat.you') : 'S'}</div>
      <div className="chat__bubble">
        <CompactionNotice message={msg.compactionNotice ?? ''} />
        {msg.role === 'user' && msg.images?.length && msg.agentId && (
          <MessageImages images={msg.images} agentId={msg.agentId} sessionId={sessionId} />
        )}
        {msg.content && <div className="md-bubble"><BoundedMessageText text={msg.content} id={msg.id} /></div>}
        {msg.role === 'user' && userNotice}
        {msg.timestamp && <div className="chat__timestamp" title={formatTimestamp(msg.timestamp, true)}>{formatTimestamp(msg.timestamp)}</div>}
        <div className="chat__bubble-actions">
          <button className="chat__msg-action-btn" title={t('common.edit')} aria-label={t('chat.editMessage')} onClick={() => onStartEdit(msg)}>✏</button>
          <button className="chat__msg-action-btn chat__msg-action-btn--danger" title={t('common.delete')} aria-label={t('chat.deleteMessage')} onClick={() => onDeleteMessage(msg.id)}>🗑</button>
        </div>
      </div>
    </div>
  );
}

/**
 * 自定义比较器：只在影响该条渲染的数据变化时重渲。
 * 事件回调身份故意不比较，携带展示数据的渲染参数按引用比较。
 */
function areEqual(prev: MessageItemProps, next: MessageItemProps): boolean {
  if (prev.msg !== next.msg) return false;
  if (prev.sessionId !== next.sessionId || prev.inlineCompaction !== next.inlineCompaction) return false;
  if (prev.compactionMarkers !== next.compactionMarkers && (
    prev.compactionMarkers?.length !== next.compactionMarkers?.length
    || prev.compactionMarkers?.some((marker, index) => marker !== next.compactionMarkers?.[index])
  )) return false;
  if (prev.isStreaming !== next.isStreaming) return false;
  if (prev.compacting !== next.compacting) return false;
  if (prev.isEditing !== next.isEditing) return false;
  if (prev.userNotice !== next.userNotice || prev.renderHumanInput !== next.renderHumanInput
    || prev.renderCollaboration !== next.renderCollaboration || prev.renderTeamActivity !== next.renderTeamActivity) return false;
  if (prev.onReattachOmittedImages !== next.onReattachOmittedImages) return false;
  if (prev.askStatus !== next.askStatus || prev.askStatusDetail !== next.askStatusDetail) return false;
  if (prev.agent?.id !== next.agent?.id || prev.agent?.name !== next.agent?.name) return false;
  if (prev.agent?.avatar?.version !== next.agent?.avatar?.version) return false;
  if (next.isEditing && (prev.editContent !== next.editContent || prev.editError !== next.editError)) return false;
  return true;
}

const MessageItem = memo(MessageItemInner, areEqual);
export default MessageItem;
