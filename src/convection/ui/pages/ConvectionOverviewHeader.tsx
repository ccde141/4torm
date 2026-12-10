import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ActionButton, WorkspaceButton } from '../../../components/common/ControlPrimitives';
import { useLocale } from '../../../i18n/LocaleContext';
import type { Agent } from '../../../types';
import type { ConvectionPlanSnapshot } from './convection-control-client';
import type { ConvectionRoomSummary } from './useConvectionConferenceFeed';
import { ConvectionPopover } from './ConvectionPopover';
import { ConvectionRoundProgress } from './ConvectionRoundProgress';
import ConvectionSpeakerOrder from './ConvectionSpeakerOrder';
import './convection-overview.css';

interface Props {
  session: ConvectionRoomSummary;
  agents: Agent[];
  plan?: ConvectionPlanSnapshot | null;
  progressPlan?: ConvectionPlanSnapshot | null;
  progressId?: string;
  progressSuspended?: boolean;
  disconnected?: boolean;
  busy: boolean;
  open: boolean;
  onOpenChange(open: boolean): void;
  interruption?: string;
  configurationPending?: boolean;
  controlPending?: boolean;
  title: ReactNode;
  usage: { title: string; label: string };
  onOpenWorkspace(): void;
  onMove(from: number, to: number): Promise<boolean>;
  onRemove(agentId: string): Promise<boolean>;
  onAdd(agentId: string): Promise<boolean>;
  onChair(agentId: string): Promise<boolean>;
  onTopic(topic: string): Promise<void | boolean>;
  onPause(): void;
  onResume(): void;
  onStop(): void;
}

type Feedback = { area: 'topic' | 'members'; text: string; error?: boolean };

export function ConvectionOverviewHeader({ session, agents, plan, progressPlan = plan, progressId, progressSuspended,
  disconnected, busy, open, onOpenChange, interruption,
  configurationPending, controlPending, title, usage, onOpenWorkspace, onMove, onRemove, onAdd, onChair,
  onTopic, onPause, onResume, onStop }: Props) {
  const { t } = useLocale();
  const [topic, setTopic] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<Feedback>();
  const writing = useRef(false);
  const form = useRef<HTMLDivElement>(null);
  const overviewAnchor = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef<HTMLElement | null>(null);
  const ids = session.participantAgentIds;
  const current = plan?.steps[plan.currentStepIndex];
  const agentName = (id: string) => agents.find(agent => agent.id === id)?.name || id;
  const status = plan?.state === 'paused' ? t('convection.overview.paused', { count: plan.steps.length - plan.currentStepIndex })
    : plan ? t('convection.overview.running', { round: plan.roundIndex, rounds: plan.totalRounds,
        speaker: current ? t(current.state === 'speaking' ? 'convection.page.speakerSpeaking' : 'convection.page.speakerPreparing',
          { agent: agentName(current.agentId) }) : t('convection.plan.waitHost') })
    : busy ? t('convection.overview.busy') : interruption ? t('convection.overview.feedback')
    : t('convection.overview.idle', { count: ids.length });
  const writingSettings = saving || !!configurationPending;
  const locked = writingSettings || !!controlPending || busy || (!!plan && plan.state !== 'paused');
  const chairs = agents.filter(agent => !ids.includes(agent.id));
  const candidates = chairs.filter(agent => agent.id !== session.chairAgentId);
  const preferredWidth = Math.max(34, Math.min(ids.length, 6) * 11 + 2);

  useLayoutEffect(() => {
    const previous = restoreFocus.current;
    if (!previous || writingSettings) return;
    restoreFocus.current = null;
    if (!open || document.activeElement !== document.body) return;
    const next = previous.isConnected && !previous.matches(':disabled') ? previous
      : form.current?.querySelector<HTMLElement>('.conv-overview__members select:not(:disabled), .conv-overview__members button[aria-disabled=false]');
    next?.focus({ preventScroll: true });
  }, [writingSettings, open, notice]);

  async function change(area: Feedback['area'], label: string, success: string, write: () => Promise<void | boolean>) {
    if (locked || writing.current) return;
    writing.current = true;
    const focused = document.activeElement;
    restoreFocus.current = focused instanceof HTMLElement && form.current?.contains(focused) ? focused : null;
    setSaving(true);
    setNotice({ area, text: t('convection.overview.updating', { action: label }) });
    let done = false;
    try { done = (await write()) !== false; } catch { /* Keep the current server-projected configuration. */ }
    finally { writing.current = false; setSaving(false); }
    setNotice({ area, text: done ? success : area === 'topic' ? t('convection.overview.saveFailed')
      : t('convection.overview.changeFailed', { action: label }), error: !done });
    if (done && area === 'topic') setTopic(null);
  }
  const feedback = (area: Feedback['area']) => notice?.area === area &&
    <p className="conv-overview__feedback" role={notice.error ? 'alert' : 'status'}>{notice.text}</p>;

  return <header className="conv__meeting-head glass-panel-backing">
    <div className="conv-meeting__header monsoon-toolbar-actions">
      <div className="conv-meeting__title">{title}</div>
      <div className="conv-meeting__overview" ref={overviewAnchor}>
      <ConvectionPopover label={t('convection.overview.title')} open={open} preferredWidth={`${preferredWidth}rem`}
        onOpenChange={value => {
          if (value && !writing.current) { setTopic(null); setNotice(undefined); }
          onOpenChange(value);
        }} trigger={<><span>{t('convection.overview.title')}</span><span className="conv-meeting__status">{status}</span></>}>
        <div ref={form} className="conv-overview">
          {interruption && <div className="conv-overview__interruption" role="status">
            <strong>{t('convection.overview.feedback')}</strong><span>{interruption}</span>
          </div>}
          <section><div className="conv-overview__label"><h3>{t('convection.overview.topic')}</h3>
            {topic === null && <ActionButton compact disabled={locked}
              onClick={() => { setNotice(undefined); setTopic(session.topic); }}>{t('common.edit')}</ActionButton>}
          </div>
          {topic === null ? <p>{session.topic || t('convection.overview.emptyTopic')}</p> : <form onSubmit={e => {
            e.preventDefault();
            if (topic.trim()) void change('topic', t('convection.overview.topic'), t('convection.overview.topicSaved'), () => onTopic(topic.trim()));
          }}>
            <input aria-label={t('convection.overview.topic')} autoFocus value={topic}
              onChange={e => setTopic(e.target.value)} disabled={locked} />
            <ActionButton type="submit" compact disabled={locked || !topic.trim()}>{t('common.save')}</ActionButton>
            <ActionButton compact disabled={saving} onClick={() => { setTopic(null); setNotice(undefined); }}>{t('common.cancel')}</ActionButton>
          </form>}
          {feedback('topic')}
          </section>
          <section className="conv-overview__members">
            <div className="conv-overview__label">
              <h3>{t('convection.overview.members')}</h3>
              <span className="conv-overview__count">{t('convection.overview.memberCount', { count: ids.length })}</span>
            </div>
            {plan?.state === 'paused' && <p className="conv-overview__hint">{t('convection.overview.pausedRoster')}</p>}
            <div className="conv-overview__selects">
              <label>{t('convection.page.addSpeaker')}
                <select value="" disabled={locked || !candidates.length} onChange={e => {
                  const id = e.target.value;
                  if (id) void change('members', t('convection.overview.add', { agent: agentName(id) }),
                    t('convection.overview.added', { agent: agentName(id) }), () => onAdd(id));
                }}>
                  <option value="">{t(!candidates.length
                    ? 'convection.overview.noCandidate' : 'convection.overview.selectMember')}</option>
                  {candidates.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
                </select>
              </label>
              <label>{t('convection.page.chair')}
                <select value={session.chairAgentId} disabled={locked || !candidates.length} onChange={e => {
                  const id = e.target.value;
                  void change('members', t('convection.overview.chairChange', { agent: agentName(id) }),
                    t('convection.overview.chairUpdated', { agent: agentName(id) }), () => onChair(id));
                }}>
                  {!chairs.some(agent => agent.id === session.chairAgentId) &&
                    <option value={session.chairAgentId}>{agentName(session.chairAgentId)}</option>}
                  {chairs.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
                </select>
              </label>
            </div>
            {feedback('members')}
            <ConvectionSpeakerOrder ids={ids} agents={agents} disabled={locked}
              onMove={(from, to) => {
                const agent = agentName(ids[from]);
                void change('members', t(from > to ? 'convection.page.speakerEarlier' : 'convection.page.speakerLater', { agent }),
                  t('convection.overview.moved', { agent, position: to + 1 }), () => onMove(from, to));
              }}
              onRemove={id => void change('members', t('convection.page.speakerRemove', { agent: agentName(id) }),
                t('convection.overview.removed', { agent: agentName(id) }), () => onRemove(id))} />
          </section>
        </div>
      </ConvectionPopover>
      {progressPlan && <ConvectionRoundProgress key={progressId ?? progressPlan.runId}
        plan={progressPlan} agents={agents} suspended={open || progressSuspended} disconnected={disconnected} anchor={overviewAnchor} />}
      </div>
      {plan && <>
        <button type="button" className="work-surface work-control conv-meeting__trigger"
          disabled={controlPending || writingSettings || plan.state === 'pause_pending' || (plan.state === 'paused' && busy)}
          onClick={plan.state === 'paused' ? onResume : onPause}>{t(plan.state === 'paused' ? 'convection.plan.resume'
            : plan.state === 'pause_pending' ? 'convection.plan.pausing' : 'convection.plan.pause')}</button>
        <button type="button" className="work-surface work-control conv-meeting__trigger"
          disabled={controlPending || writingSettings || (plan.state === 'paused' && busy)}
          onClick={onStop}>{t('convection.plan.stop')}</button>
      </>}
      <WorkspaceButton className="conv-meeting__workspace" onClick={onOpenWorkspace}
        aria-label={t('convection.page.openWorkspace')} title={t('convection.page.openWorkspace')}>
        {t('convection.page.workspace')}
      </WorkspaceButton>
      <span className="conv__header-tokens" title={usage.title}>{usage.label}</span>
    </div>
  </header>;
}
