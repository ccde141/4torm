import { ConvectionReadingViewport } from './ConvectionReadingViewport';
import React, { memo } from 'react';
import { CompactionNotice } from '../../../components/common/CompactionNotice';
import { CompactionHistory } from '../../../components/common/CompactionHistory';
import { isCompactionHistory } from '../../../components/common/compaction-history';
import { CompactionStatus } from '../../../components/common/CompactionStatus';
import ComposerDraftLabel from '../../../components/common/ComposerDraftLabel';
import { renderTextWithCode } from '../../../engine/markdown';
import QueuedChips, { MAX_QUEUE } from '../../../components/chat/QueuedChips';
import { formatTimestamp } from '../../../utils/time';
import { resolveConvectionAgent } from './convection-message-map';
import ConvectionTurnCard from './ConvectionTurnCard';
import ConvectionChairMessage from './ConvectionChairMessage';
import { ConvectionOverviewHeader } from './ConvectionOverviewHeader';
import { ConvectionComposerTools } from './ConvectionComposerTools';
import { ConvectionRoomDetails } from './ConvectionRoomDetails';
import AgentAvatar from '../../../components/agents/AgentAvatar';
import { formatConvectionUsage } from './convection-token-usage';
import { useConvectionController } from './useConvectionController';
import { useConvectionMeetingMenu } from './useConvectionMeetingMenu';
import type { ConvectionPageProps } from './useConvectionSessionRuntime';
import '../../../styles/components/convection.css';

export default memo(function ConvectionPage(props: ConvectionPageProps) {
  const {
    translate, locale, agents, sessions, activeSession,
    activeId, msgs, cMsgs, publicNotice, chairNotice,
    publicCompaction, chairCompaction, activeRunId, busy, cBusy,
    abortRef, cAbortRef, loadSession, feedDisconnected, plan, progressPlan, progressId,
    updateTopic, pausePlan, resumePlan, stopPlan, publicComposerMode, chairComposerMode, requestRoundAbort, creating,
    deletingSessionId, editingTitle, setEditingTitle, editValue, setEditValue,
    editingMessageId, editMsgContent, setEditMsgContent, cRef, chairOpen,
    toggleChair, handleNew, handleRename, handleDelete, handleJoin,
    handleLeave, handleSetChair, handleReorder, handleOpenWorkspace, handleStartEdit,
    handleSaveEdit, handleCancelEdit, handleDeleteMsg, convRef, inputRef,
    cInputRef, queue, input, setInput, cInput,
    setCInput, handleSpeak, runCommand, handleChair, removeQueuedMsg,
    configurationPending, planControlPending, planControlFailed, discussionEnd, composerDrafts, publicDraftPending,
  } = useConvectionController(props);
  const chairDraftLabelId = React.useId();
  const hasChairDraft = Boolean(cInput.trim());
  const roomBusy = busy || cBusy || publicCompaction?.phase === 'running' || chairCompaction?.phase === 'running';
  const blocked = roomBusy || Boolean(plan && plan.state !== 'paused');
  const controlsPending = configurationPending || planControlPending;
  const { menu, changeMenu } = useConvectionMeetingMenu(props.active !== false && activeSession ? activeSession.id : null,
    input, blocked, controlsPending);
  const interruption = planControlFailed ? translate('convection.overview.controlFailed')
    : feedDisconnected ? translate('convection.page.feedDisconnected')
    : !plan && !busy && discussionEnd ? translate(`convection.overview.end.${discussionEnd}`) : undefined;
  return (
    <div className="conv" ref={convRef}>
      {/* Left: session list */}
      <div className="conv__sidebar glass-panel-backing glass-secondary-rail">
        <div className="conv__sidebar-header">
          <span data-workspace-caption className="conv__sidebar-title">{translate('convection.page.rooms')}</span>
          {feedDisconnected && <span role="status" className="conv__feed-status">
            {translate('convection.page.feedDisconnected')}
          </span>}
          <button
            onClick={() => { void handleNew(); }}
            disabled={creating}
            aria-busy={creating}
            className="icon-add-btn"
            title={agents.length < 2 ? translate('convection.page.needTwoAgents') : translate('convection.page.createRoom')}
            aria-label={translate('convection.page.createRoom')}
          >+
          </button>
        </div>
        <div className="conv__sessions">
          {sessions.map(s => {
            const draft = composerDrafts.get(s.id);
            return (
              <div key={s.id} className={`conv__session-card${activeId === s.id ? ' conv__session-card--active' : ''}`}>
                <button type="button" onClick={() => loadSession(s.id)} className="conv__session-card-main"
                  aria-current={activeId === s.id ? true : undefined}>
                  <span className="conv__session-card-title-row">
                    {(draft?.public?.text.trim() || draft?.chair?.text.trim()) && <ComposerDraftLabel />}
                    <span data-workspace-caption className="conv__session-card-title" title={s.title}>{s.title}</span>
                  </span>
                  <ConvectionRoomDetails room={s} agents={agents} disconnected={feedDisconnected} />
                </button>
                <button type="button" disabled={deletingSessionId !== null} onClick={() => { void handleDelete(s.id); }}
                  className="conv__session-card-del" aria-label={translate('convection.page.deleteMeeting', { title: s.title })}>×</button>
              </div>
            );
          })}
        </div>
      </div>

      {/* Middle: chat */}
      <div className="conv__main" data-atmosphere-region="convection" style={{ flex: 1 }}>
        {activeSession ? (
          <React.Fragment key={activeSession.id}>
            <ConvectionOverviewHeader session={activeSession} agents={agents}
              open={menu === 'overview'} onOpenChange={open => changeMenu('overview', open)}
              configurationPending={configurationPending} controlPending={planControlPending} interruption={interruption}
              plan={plan} progressPlan={progressPlan} progressId={progressId} disconnected={feedDisconnected}
              progressSuspended={props.active === false || menu !== null} busy={roomBusy} title={editingTitle === activeSession.id ? (
                    <input autoFocus value={editValue} onChange={e => setEditValue(e.target.value)} onBlur={() => handleRename(activeSession.id, editValue)} onKeyDown={e => { if (e.key === 'Enter') handleRename(activeSession.id, editValue); if (e.key === 'Escape') setEditingTitle(null); }} className="conv__header-input" />
                  ) : (
                    <span data-workspace-caption onDoubleClick={() => { setEditingTitle(activeSession.id); setEditValue(activeSession.title); }} className="conv__header-title" title={translate('convection.page.rename')}>{activeSession.title}</span>
                  )}
              usage={formatConvectionUsage(activeSession.publicLatestTokenUsage, activeSession.tokenEstimate, locale,
                activeSession.publicModelUsage, activeSession.publicCurrentInput, 'public')}
              onOpenWorkspace={handleOpenWorkspace} onMove={handleReorder} onRemove={handleLeave}
              onAdd={handleJoin} onChair={handleSetChair} onTopic={updateTopic}
              onPause={pausePlan} onResume={resumePlan} onStop={stopPlan} />
            {/* Messages */}
            <ConvectionReadingViewport messages={msgs}>
              <CompactionNotice message={publicNotice} />
              {msgs.map((m, i) => {
                const messageId = m.recordId;
                const editable = messageId && !m.streaming && m.execution?.status !== 'running';
                // 编辑态
                if (messageId && editingMessageId === messageId) {
                  return (
                    <div key={i} className={`chat__message chat__message--${m.speaker === '人类' ? 'user' : 'assistant'}`}>
                      {m.speaker === '人类'
                        ? <div className="chat__avatar">{translate('convection.page.you')}</div>
                        : <AgentAvatar agent={resolveConvectionAgent(agents, m.speaker, m.agentId)} className="chat__avatar" fallback={m.speaker.slice(0, 2)} />}
                      <div className="chat__bubble chat__bubble--editing">
                        <textarea className="chat__edit-textarea" value={editMsgContent} onChange={e => setEditMsgContent(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') handleCancelEdit(); if (e.key === 'Enter' && e.ctrlKey) handleSaveEdit(); }} rows={4} autoFocus />
                        <div className="chat__edit-actions">
                          <button onClick={handleSaveEdit}>{translate('common.save')}</button>
                          <button onClick={handleCancelEdit}>{translate('common.cancel')}</button>
                        </div>
                        {m.timestamp && <div className="chat__timestamp" title={formatTimestamp(m.timestamp, true)}>{formatTimestamp(m.timestamp)}</div>}
                      </div>
                    </div>
                  );
                }
                if (m.speaker === '人类') {
                  return (
                    <div key={i} className="chat__message chat__message--user">
                      <div className="chat__avatar">{translate('convection.page.you')}</div>
                      <div className="chat__bubble">
                        <div className="chat__content">{renderTextWithCode(m.content, `conv-u-${i}`)}</div>
                        <footer className="conv__human-footer">
                          {m.timestamp && <time className="chat__timestamp" dateTime={m.timestamp}
                            title={formatTimestamp(m.timestamp, true)}>{formatTimestamp(m.timestamp)}</time>}
                          {editable && <div className="chat__bubble-actions">
                            <button className="chat__msg-action-btn" title={translate('common.edit')} aria-label={translate('chat.editMessage')} onClick={() => handleStartEdit(messageId)}>✏</button>
                            <button className="chat__msg-action-btn chat__msg-action-btn--danger" title={translate('common.delete')} aria-label={translate('chat.deleteMessage')} onClick={() => handleDeleteMsg(messageId)}>🗑</button>
                          </div>}
                        </footer>
                      </div>
                    </div>
                  );
                }
                return <ConvectionTurnCard key={`${activeId}-${i}`} message={m} suppressWaiting={publicCompaction?.phase === 'running'}
                  agent={resolveConvectionAgent(agents, m.speaker, m.agentId)} messageId={`conv-${i}`}
                  mediaScope={activeId ? { feature: 'convection', sessionId: activeId } : undefined}
                  onEdit={editable ? () => handleStartEdit(messageId) : undefined}
                  onDelete={editable ? () => handleDeleteMsg(messageId) : undefined} />;
              })}
            </ConvectionReadingViewport>
            {/* Input */}
            <div className="chat__input-area conversation-composer-surface">
              <CompactionStatus activity={publicCompaction} />
              <QueuedChips items={queue} onRemove={i => { if (activeId) removeQueuedMsg(activeId, i); }} />
              <div className="chat__input-wrapper">
                <textarea ref={inputRef} className="chat__input" value={input} onChange={e => setInput(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (!controlsPending) handleSpeak(); } }} placeholder={publicCompaction?.phase === 'running'
                  ? translate(publicCompaction.operation === 'reset' ? 'compaction.status.resetting' : 'compaction.status.running')
                  : publicComposerMode === 'blocked' ? translate('convection.page.privateRunning') : busy ? translate('convection.page.publicStreaming') : translate('convection.page.publicPlaceholder')} rows={1} />
              </div>
              <ConvectionComposerTools input={input} ids={activeSession.participantAgentIds}
                planOpen={menu === 'plan'} onPlanOpenChange={open => changeMenu('plan', open)}
                commandsOpen={menu === 'commands'} onCommandsOpenChange={open => changeMenu('commands', open)}
                agents={agents} blocked={blocked} configurationPending={controlsPending}
                onMove={handleReorder} onStart={selection => void handleSpeak(undefined, selection)}
                onCompact={() => void runCommand('/compact')} onReset={() => void runCommand('/reset')}>
                {busy && (!input.trim() || publicDraftPending) ? <button type="button" className="chat__stop-btn work-surface work-control" title={translate('convection.page.stop')}
                  aria-label={translate('convection.page.stop')} disabled={planControlPending || (!abortRef.current && !activeRunId)}
                  onClick={() => { if (plan && plan.state !== 'paused') void stopPlan(); else void requestRoundAbort(abortRef.current, true); }}>■</button>
                  : <button type="button" className="chat__send-btn work-surface work-control" onClick={() => void handleSpeak()}
                    disabled={controlsPending || cBusy || !input.trim() || (busy && queue.length >= MAX_QUEUE)}
                    aria-label={translate('chat.page.send')}
                    title={busy ? translate('convection.page.enqueue') : translate('chat.page.send')}>
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
                      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><line x1="22" y1="2" x2="11" y2="13" /><polygon points="22 2 15 22 11 13 2 9 22 2" /></svg>
                  </button>}
              </ConvectionComposerTools>
            </div>
          </React.Fragment>
        ) : (
          <div className="conv__empty">{translate('convection.page.empty')}</div>
        )}
      </div>

      {/* Right: chair private — 悬浮侧板（收起为细标签，展开浮出盖在群聊上，不挤占布局） */}
      <div style={chairWrapStyle}>
        <button onClick={toggleChair} title={translate('convection.page.expandChair')} aria-label={translate('convection.page.expandChair')}
          aria-describedby={hasChairDraft ? chairDraftLabelId : undefined} aria-hidden={chairOpen} tabIndex={chairOpen ? -1 : 0}
          style={{ ...chairTabStyle, opacity: chairOpen ? 0 : 1, pointerEvents: chairOpen ? 'none' : 'auto' }}>
          <span style={{ fontSize: '13px' }}>🗣️</span>
          <span style={{ writingMode: 'vertical-rl', letterSpacing: '0.2em', fontWeight: 'var(--font-semibold)' }}>{translate('convection.page.chair')}</span>
          {hasChairDraft && <span id={chairDraftLabelId} className="conv__chair-tab-draft"><ComposerDraftLabel /></span>}
          <span style={{ writingMode: 'vertical-rl', fontSize: '10px', color: 'var(--color-accent)', marginTop: 'auto' }}>{translate('convection.page.expand')}</span>
        </button>
        <div aria-hidden={!chairOpen} inert={!chairOpen} className="conv__chair-panel glass-chat-panel" style={{ ...chairPanelStyle, opacity: chairOpen ? 1 : 0, transform: chairOpen ? 'translateX(0) scale(1)' : 'translateX(30px) scale(0.985)', pointerEvents: chairOpen ? 'auto' : 'none' }}>
        <div className="conv__chair-header">
          <span className="conv__chair-name">{translate('convection.page.chairPrivate')}</span>
          {hasChairDraft && <ComposerDraftLabel />}
          {activeSession && <span title={formatConvectionUsage(activeSession.chairTokenUsage, 0, locale, activeSession.chairModelUsage, activeSession.chairCurrentInput).title}>{formatConvectionUsage(activeSession.chairTokenUsage, 0, locale, activeSession.chairModelUsage, activeSession.chairCurrentInput).label}</span>}
          <div style={{ flex: 1 }} />
          <button onClick={toggleChair} title={translate('convection.page.collapse')} aria-label={translate('convection.page.collapseChair')} style={chairCollapseBtnStyle}>×</button>
        </div>
        <div ref={cRef} className="conv__chair-messages">
          <CompactionNotice message={chairNotice} />
          {cMsgs.map((m, i) => m.role === 'system' && isCompactionHistory(m.content)
            ? <CompactionHistory key={`${activeId}-${i}`} content={m.content} handoff />
            : <ConvectionChairMessage key={`${activeId}-${i}`} message={m} messageId={`chair-${i}`}
              suppressWaiting={chairCompaction?.phase === 'running'} />)}
        </div>
        <div className="chat__input-area conversation-composer-surface">
          <CompactionStatus activity={chairCompaction} />
          <div className="chat__input-wrapper">
            <textarea ref={cInputRef} className="chat__input" value={cInput} onChange={e => setCInput(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); handleChair(); } }} placeholder={!activeId ? '' : chairCompaction?.phase === 'running'
              ? translate(chairCompaction.operation === 'reset' ? 'compaction.status.resetting' : 'compaction.status.running')
              : chairComposerMode === 'blocked' ? translate('convection.page.publicRunning') : translate('convection.page.chairPlaceholder')} disabled={!activeId} rows={1} />
            {cBusy ? (
              <button className="chat__stop-btn" onClick={() => {
                void requestRoundAbort(cAbortRef.current, false);
              }} disabled={!cAbortRef.current && !activeRunId} title={translate('convection.page.stop')}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="1" /></svg>
              </button>
            ) : chairComposerMode === 'blocked' ? (
              <button className="chat__send-btn" disabled title={translate('convection.page.publicRunning')}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="22" y1="2" x2="11" y2="13" /><polygon points="22 2 15 22 11 13 2 9 22 2" /></svg>
              </button>
            ) : (
              <button className="chat__send-btn" onClick={handleChair} disabled={!cInput.trim() || !activeId}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="22" y1="2" x2="11" y2="13" /><polygon points="22 2 15 22 11 13 2 9 22 2" /></svg>
              </button>
            )}
          </div>
        </div>
        </div>
      </div>
    </div>
  );
});

// ── 会议助理悬浮侧板样式（与气旋 ChairDrawer / 季风任务板统一：玻璃 + 企宣缓动滑入） ──
const CHAIR_TAB_W = 34;
const CHAIR_PANEL_W = 360;
/** 外壳：只占细标签宽度，展开面板绝对定位悬浮在其左侧，不撑宽布局 */
const chairWrapStyle: React.CSSProperties = { position: 'relative', flexShrink: 0, height: '100%', width: CHAIR_TAB_W };
/** 收起态竖标签：玻璃质感 + 圆角左缘 */
const chairTabStyle: React.CSSProperties = {
  position: 'absolute', top: 0, right: 0, bottom: 0, width: CHAIR_TAB_W, zIndex: 4,
  display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-start',
  gap: 'var(--space-2)', padding: 'var(--space-3) 0',
  background: 'var(--glass-bg-strong)', backdropFilter: 'blur(var(--glass-blur))', WebkitBackdropFilter: 'blur(var(--glass-blur))',
  color: 'var(--color-text-secondary)', cursor: 'pointer',
  border: '1px solid var(--glass-border)', borderRight: 'none',
  borderTopLeftRadius: 'var(--radius-md)', borderBottomLeftRadius: 'var(--radius-md)',
  boxShadow: '-4px 0 16px -10px rgba(0,0,0,0.35)',
  transition: 'opacity var(--duration-normal) var(--ease-out-expo)',
};
/** 展开态面板：右锚定悬浮盖在群聊上，企宣级强减速滑入（位移 + 极轻缩放） */
const chairPanelStyle: React.CSSProperties = {
  position: 'absolute', top: 0, right: 0, height: '100%', width: CHAIR_PANEL_W, zIndex: 20,
  display: 'flex', flexDirection: 'column', minWidth: 0, transformOrigin: 'right center',
  borderLeft: '1px solid var(--glass-border)',
  boxShadow: '-8px 0 28px -12px rgba(0,0,0,0.45)',
  transition: 'opacity var(--duration-normal) var(--ease-out-expo), transform var(--duration-emphasized) var(--ease-emphasized)',
};
const chairCollapseBtnStyle: React.CSSProperties = {
  width: 22, height: 22, display: 'flex', alignItems: 'center', justifyContent: 'center',
  background: 'transparent', color: 'var(--color-text-tertiary)', border: 'none',
  borderRadius: 'var(--radius-sm)', fontSize: 'var(--text-md)', cursor: 'pointer', lineHeight: 1, flexShrink: 0,
};
