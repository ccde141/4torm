import { useId, useMemo, useState, type MouseEvent } from 'react';
import { MONSOON_SESSION_TIERS, compareMonsoonSessionOrder, monsoonSessionActivityAt,
  type MonsoonSessionTier } from '../../../server/src/shared/monsoon-session-organization';
import type { MonsoonIndicatorState } from './monsoon-indicator-state';
import { formatTokenUsage, type TokenUsage } from '../../store/chat-token';
import type { Agent } from '../../types';
import type { ChatSession } from '../../store/chat';
import type { SessionListRead } from './useSessionList';
import { useLocale } from '../../i18n/LocaleContext';
import type { Locale } from '../../i18n/locale';
import { PresenceItems } from '../common/PresenceItems';
import { FoldBody } from '../common/ControlPrimitives';
import { sessionUsageKey, type SessionUsageDisplay } from './session-list-state';
import { formatInputEstimate, formatModelUsage, type ModelRequestUsage } from '../../lib/model-usage';
import { formatMonsoonSessionTime } from './session-time';
import { MonsoonSessionMenu, type SessionMenuAnchor } from './MonsoonSessionMenu';
import ComposerDraftLabel from '../common/ComposerDraftLabel';
import './monsoon-session-list.css';

export interface MonsoonSidebarProps {
  agents: Agent[];
  selectedAgent: Agent | null;
  sessions: ChatSession[];
  listRead?: SessionListRead;
  agentIndicators: ReadonlyMap<string, MonsoonIndicatorState>;
  sessionIndicators: ReadonlyMap<string, MonsoonIndicatorState>;
  displayUsage?: SessionUsageDisplay;
  copying?: ReadonlySet<string>;
  creatingSession?: boolean;
  activeSessionId: string | null;
  hasDraft?(agentId: string, sessionId?: string | null): boolean;
  isRunning?(sessionId: string): boolean;
  selectAgent(agent: Agent): void;
  selectSession(sessionId: string): void;
  newSession(): void;
  setSessionTier(session: ChatSession, tier: MonsoonSessionTier): void;
  branchSession(session: ChatSession): void;
  deleteSession(session: ChatSession): void;
}

export function MonsoonSidebar(props: MonsoonSidebarProps) {
  const { t } = useLocale();
  return <div className="monsoon-sidebar-surface glass-panel-backing glass-secondary-rail">
    <aside className="monsoon-sidebar" style={panelStyle}>
    <div style={{ marginBottom: 'var(--space-4)' }}>
      <div data-workspace-caption style={labelStyle}>Agent</div>
      <div className="monsoon-agent-list" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {props.agents.map(agent => {
          const indicator = props.agentIndicators.get(agent.id) ?? 'idle';
          const status = t(`chat.indicator.${indicator}`);
          return <button key={agent.id} onClick={() => props.selectAgent(agent)}
            className={`monsoon-agent-item work-control work-tile${agent.id === props.selectedAgent?.id ? ' monsoon-agent-item--active' : ''}`}
            data-indicator={indicator} title={status} aria-description={status}
            aria-pressed={agent.id === props.selectedAgent?.id}>
            <span data-workspace-caption className="text-truncate">{agent.name}</span>
            {props.hasDraft?.(agent.id, agent.id === props.selectedAgent?.id ? null : undefined) && <ComposerDraftLabel />}
          </button>;
        })}
      </div>
    </div>
    {props.selectedAgent ? <>
      <div className="monsoon-session-heading" style={sessionHeadingStyle}>
        <div data-workspace-caption style={labelStyle}>{t('chat.page.sessions')}</div>
        <button onClick={() => props.newSession()} className="icon-add-btn work-control"
          disabled={props.creatingSession} aria-busy={props.creatingSession}
          title={t('chat.page.newSession')} aria-label={t('chat.page.newSession')}>+</button>
      </div>
      <MonsoonSessionList key={props.selectedAgent.id} {...props} />
    </> : <div style={emptyListStyle}>{t('chat.page.selectAgent')}</div>}
    </aside>
  </div>;
}

const sessionKey = (session: ChatSession) => session.id;

function MonsoonSessionList(props: MonsoonSidebarProps) {
  const { t, locale } = useLocale();
  const listRead = props.listRead ?? 'ready';
  const archiveId = useId();
  const menuId = useId();
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [menu, setMenu] = useState<SessionMenuAnchor | null>(null);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const groups = useMemo(() => {
    const result = new Map<MonsoonSessionTier, ChatSession[]>(MONSOON_SESSION_TIERS.map(tier => [tier, []]));
    for (const session of [...props.sessions].sort(compareMonsoonSessionOrder)) {
      result.get(session.tier ?? 'unassigned')!.push(session);
    }
    return result;
  }, [props.sessions]);
  const sessionsById = useMemo(() => new Map(props.sessions.map(session => [session.id, session])), [props.sessions]);
  const actionSession = menu && sessionsById.get(menu.id);

  function openMenu(button: HTMLButtonElement, id: string, pointer?: { x: number; y: number }) {
    const rect = button.getBoundingClientRect();
    setMenu({ id, trigger: button, x: pointer?.x ?? rect.right + 4, y: pointer?.y ?? rect.top });
  }

  function contextMenu(event: MouseEvent<HTMLDivElement>, id: string) {
    event.preventDefault();
    const trigger = event.currentTarget.querySelector<HTMLButtonElement>('.monsoon-session-more')!;
    openMenu(trigger, id, event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : undefined);
  }

  function renderSession(session: ChatSession) {
    const indicator = props.sessionIndicators.get(session.id) ?? 'idle';
    const status = t(`chat.indicator.${indicator}`);
    const previous = props.displayUsage?.[sessionUsageKey(session)] ?? session.tokenUsage;
    const tokens = sessionTokens(session, locale, previous, props.isRunning?.(session.id) ?? false);
    const timestamp = monsoonSessionActivityAt(session);
    const time = formatMonsoonSessionTime(timestamp, locale);
    const created = timestamp === session.createdAt;
    const dateLabel = t(created ? 'chat.sidebar.created' : 'chat.sidebar.updated', { time });
    const current = props.activeSessionId === session.id;
    const moreLabel = t('chat.sidebar.more', { title: session.title });
    return <div className="monsoon-session-row" onContextMenu={event => contextMenu(event, session.id)}
      onKeyDown={event => {
        if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
        event.preventDefault();
        openMenu(event.currentTarget.querySelector<HTMLButtonElement>('.monsoon-session-more')!, session.id);
      }}>
      <button type="button" className={`session-item monsoon-session-item work-control work-tile${current ? ' session-item--active' : ''}`}
        data-indicator={indicator} title={session.title} aria-description={status}
        aria-current={current ? 'true' : undefined} onClick={() => props.selectSession(session.id)}>
        <span className="session-item__title">
          <span data-workspace-caption className="text-truncate">{session.title}</span>
          {props.hasDraft?.(session.agentId, session.id) && <ComposerDraftLabel />}
        </span>
        <span className="session-item__meta">
          {props.copying?.has(sessionUsageKey(session)) ? <span role="status">{t('chat.session.copying')}</span>
            : time && <time dateTime={timestamp} title={dateLabel} className="text-truncate">{created ? dateLabel : time}</time>}
          <span className="session-item__tokens" title={tokens.title}>{tokens.label}</span>
        </span>
      </button>
      <button type="button" className="monsoon-session-more work-control" aria-haspopup="menu"
        popoverTarget={menuId} aria-expanded={openMenuId === session.id} aria-label={moreLabel} title={moreLabel}
        onClick={event => {
          event.preventDefault();
          const popup = event.currentTarget.popoverTargetElement;
          if (menu?.id === session.id && popup instanceof HTMLElement && popup.matches(':popover-open')) popup.hidePopover();
          else openMenu(event.currentTarget, session.id);
        }}>⋯</button>
    </div>;
  }

  return <div className="session-list monsoon-session-list" aria-busy={listRead === 'pending'}>
    {!props.sessions.length && listRead === 'ready' && <div style={emptyListStyle}>{t('chat.page.noSessions')}</div>}
    {typeof listRead === 'object' && <div role="alert" style={emptyListStyle}>{listRead.error}</div>}
    {Array.from(groups, ([tier, sessions]) => {
      if (!sessions.length) return null;
      const archived = tier === 'archived';
      const label = t(`chat.sidebar.tier.${tier}`);
      const rows = <div className="monsoon-session-group__items">
        <PresenceItems items={sessions} scope="sessions" getKey={sessionKey}
          render={session => {
            const latest = sessionsById.get(session.id);
            if (latest && (latest.tier ?? 'unassigned') !== tier) return null;
            return renderSession(latest ?? session);
          }} />
      </div>;
      return <section className="monsoon-session-group" aria-label={label} key={tier}>
        {archived ? <button type="button" className="monsoon-session-group__toggle work-control"
          aria-controls={archiveId} aria-expanded={archiveOpen} onClick={() => setArchiveOpen(open => !open)}>
          <span aria-hidden="true" className="monsoon-archive-caret" />{label}
          <span className="monsoon-archive-count">{sessions.length}</span>
        </button> : <h3 className="monsoon-session-group__title">{label}</h3>}
        {archived ? <FoldBody id={archiveId} open={archiveOpen}>{rows}</FoldBody> : rows}
      </section>;
    })}
    {menu && actionSession && <MonsoonSessionMenu key={menu.id} id={menuId} anchor={menu} session={actionSession}
      onOpenChange={open => setOpenMenuId(open ? menu.id : null)} setSessionTier={props.setSessionTier}
      branchSession={props.branchSession} deleteSession={props.deleteSession} />}
  </div>;
}

function sessionTokens(session: ChatSession, locale: Locale, previous: TokenUsage | undefined, running: boolean) {
  const { currentInput, messageRevision, modelUsage } = session;
  const estimate = typeof currentInput?.contextRevision === 'number' && messageRevision !== undefined
    && currentInput.contextRevision !== messageRevision ? undefined : currentInput;
  const current = formatInputEstimate(estimate, locale, modelUsage);
  const latest = modelUsage?.latest;
  const english = locale === 'en-US';
  if (running && latest && (latest.state === 'sent' || latest.state === 'streaming') && latest.wasSent !== false
    && !estimate?.active && (!current || !estimate || Date.parse(latest.startedAt) > Date.parse(estimate.estimatedAt))) {
    const live = formatModelUsage(modelUsage, locale);
    if (live) return { ...live, title: `${english ? 'Current model request' : '本轮模型请求'} · ${live.title}` };
  }
  if (current) return current;

  const last = modelUsage && Object.values(modelUsage.requests).reduce<ModelRequestUsage | undefined>((covered, request) => {
    if (request.purpose !== 'conversation' || request.state === 'prepared' || request.wasSent === false) return covered;
    return !covered || request.startedAt >= covered.startedAt ? request : covered;
  }, undefined);
  const fallback = formatModelUsage(modelUsage && { ...modelUsage, latest: last }, locale, previous)
    ?? formatTokenUsage(previous, locale);
  const unavailable = english ? 'Current input estimate unavailable' : '当前上下文预估暂不可用';
  return { label: fallback.label === '--' ? fallback.label : `${english ? 'Last' : '上次'} ${fallback.label}`,
    title: `${unavailable} · ${fallback.title}` };
}

const panelStyle: React.CSSProperties = { width: '100%',
  padding: 'var(--space-4)', overflowY: 'auto', flexShrink: 0, display: 'flex', flexDirection: 'column' };
const labelStyle: React.CSSProperties = { fontSize: 'var(--text-xs)', fontWeight: 'var(--font-semibold)',
  textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--glass-text-secondary)',
  textShadow: 'var(--glass-small-text-shadow)',
  marginBottom: 'var(--space-1)' };
const sessionHeadingStyle: React.CSSProperties = { display: 'flex', justifyContent: 'space-between',
  alignItems: 'center', marginBottom: 'var(--space-2)' };
const emptyListStyle: React.CSSProperties = { padding: 'var(--space-4)', color: 'var(--glass-text-muted)',
  fontSize: 'var(--text-sm)', textAlign: 'center', textShadow: 'var(--glass-small-text-shadow)' };
