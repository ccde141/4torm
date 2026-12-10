import { backendFetch } from '../../lib/backend-client';
import { WorkspaceButton } from '../common/ControlPrimitives';
import { useLocale } from '../../i18n/LocaleContext';
import type { Agent } from '../../types';
import type { useSessionList } from './useSessionList';
import type { MonsoonIndicatorState } from './monsoon-indicator-state';
import { formatMonsoonSessionTime } from './session-time';

interface Props {
  agent: Agent | null;
  sessionId: string;
  sessions: ReturnType<typeof useSessionList>;
  indicator: MonsoonIndicatorState;
  onOpenCollaboration(): void;
}

export function MonsoonConversationHeader({ agent, sessionId, sessions, indicator, onOpenCollaboration }: Props) {
  const { t, locale } = useLocale();
  const status = t(`chat.indicator.${indicator}`);
  const current = sessions.sessions.find(session => session.id === sessionId);
  const previous = sessions.lastVisit?.previousOpenedAt;
  return <header className="monsoon-conversation-header">
    <div className="monsoon-conversation-identity">
      {sessions.editingTitle
        ? <input ref={sessions.titleInputRef} className="chat__title-input"
          value={sessions.editTitleValue}
          onChange={event => sessions.setEditTitleValue(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter') void sessions.renameSession();
            if (event.key === 'Escape') sessions.setEditingTitle(false);
          }}
          onBlur={sessions.renameSession} />
        : <span data-workspace-caption className="chat__title" onDoubleClick={sessions.startRename} title={t('chat.page.rename')}>
          {current?.title}
        </span>}
      <div className="monsoon-conversation-info">
        {previous ? <time dateTime={previous} title={new Date(previous).toLocaleString(locale)}>
          {t('chat.session.previousVisit', { time: formatMonsoonSessionTime(previous, locale) })}
        </time> : sessions.lastVisit && <span>{t('chat.session.firstVisit')}</span>}
        <details key={sessionId}>
          <summary className="work-control">{t('chat.session.info')}</summary>
          <div className="monsoon-conversation-details">
            <label>{t('chat.session.id')}<input readOnly value={sessionId} onFocus={e => e.currentTarget.select()} /></label>
            {current?.branchedFromSessionId && <label>{t('chat.session.sourceId')}
              <input readOnly value={current.branchedFromSessionId} onFocus={e => e.currentTarget.select()} /></label>}
          </div>
        </details>
      </div>
    </div>
    <div className="monsoon-toolbar-actions">
      {agent && <button type="button" className="monsoon-collaboration-trigger work-surface work-control"
        data-indicator={indicator} title={status} aria-description={status} aria-haspopup="dialog" onClick={onOpenCollaboration}>
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 7h12M6 12h12M6 17h12M3 7h.01M3 12h.01M3 17h.01" />
        </svg>{t('chat.collaboration.overview')}
      </button>}
      <AgentWorkspaceButton agent={agent} indicator={indicator} />
    </div>
  </header>;
}

function AgentWorkspaceButton({ agent, indicator }: Pick<Props, 'agent' | 'indicator'>) {
  const { t } = useLocale();
  const open = async () => {
    if (!agent) return;
    const response = await backendFetch(`/api/chat/agent/${agent.id}/open-workspace`, { method: 'POST' });
    if (!response.ok) alert((await response.json().catch(() => ({})))?.error
      || t('chat.page.workspaceOpenFailed', { status: response.status }));
  };
  return <WorkspaceButton onClick={open} disabled={!agent}
    data-indicator={indicator} aria-description={t(`chat.indicator.${indicator}`)}
    title={agent ? `${t('chat.page.workspaceOpen')} · ${t(`chat.indicator.${indicator}`)}` : t('chat.page.selectAgentFirst')}>
    {t('chat.page.workspace')}
  </WorkspaceButton>;
}
