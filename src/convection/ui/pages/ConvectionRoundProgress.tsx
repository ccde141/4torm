import { memo, useState, type RefObject } from 'react';
import AgentAvatar from '../../../components/agents/AgentAvatar';
import { useLocale } from '../../../i18n/LocaleContext';
import type { Agent } from '../../../types';
import type { ConvectionPlanSnapshot } from './convection-control-client';
import { ConvectionPopover } from './ConvectionPopover';

function liveRound(plan: ConvectionPlanSnapshot) {
  const next = plan.steps[plan.currentStepIndex];
  const previous = plan.steps[plan.currentStepIndex - 1];
  // The service advances the cursor when the last speaker of a round finishes.
  // Keep that completion visible until the first speaker of the next round starts.
  return next?.state === 'waiting' && previous && previous.roundIndex < next.roundIndex
    ? previous.roundIndex : plan.roundIndex;
}

export const ConvectionRoundProgress = memo(function ConvectionRoundProgress({ plan, agents, suspended, disconnected, anchor }: {
  plan: ConvectionPlanSnapshot;
  agents: Agent[];
  suspended?: boolean;
  disconnected?: boolean;
  anchor: RefObject<HTMLElement | null>;
}) {
  const { t } = useLocale();
  const [collapsed, setCollapsed] = useState(false);
  const started = plan.state === 'paused' || plan.steps.some(step =>
    step.state === 'speaking' || step.state === 'completed' || step.state === 'failed');
  if (!started) return null;

  const round = liveRound(plan);
  const speaking = plan.steps[plan.currentStepIndex];
  const agent = speaking?.state === 'speaking' ? agents.find(item => item.id === speaking.agentId) : undefined;
  const announcement = disconnected ? t('convection.page.feedDisconnected')
    : speaking?.state === 'speaking' ? t('convection.page.speakerSpeaking', { agent: agent?.name ?? speaking.agentId }) : '';

  return <div className="conv-round-progress-control" data-suspended={suspended || undefined}>
    <ConvectionPopover label={t('convection.overview.progress')} pinnedTo={anchor} preferredWidth="36rem"
      open={!collapsed && !suspended} onOpenChange={open => setCollapsed(!open)}
      trigger={<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor"
        strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>}>
      <div className="conv-round-progress" data-disconnected={disconnected || undefined}>
        <RoundSeats plan={plan} round={round} agents={agents} />
        <span className="sr-only" role="status">{announcement}</span>
      </div>
    </ConvectionPopover>
  </div>;
});

function RoundSeats({ plan, round, agents }: { plan: ConvectionPlanSnapshot; round: number; agents: Agent[] }) {
  const { t } = useLocale();
  const [view, setView] = useState<{ live: number; selected: number }>();
  const selected = view?.live === round ? view.selected : round;
  const seats = plan.steps.filter(step => step.roundIndex === selected);
  return <>
    <div className="conv-round-progress__header">
      {plan.totalRounds > 1 ? <select aria-label={t('convection.overview.rounds')} value={selected}
        onChange={event => setView({ live: round, selected: Number(event.target.value) })}>
        {Array.from({ length: plan.totalRounds }, (_, index) => index + 1).map(value =>
          <option key={value} value={value}>{t('convection.overview.round', { round: value })}</option>)}
      </select> : <strong>{t('convection.overview.round', { round })}</strong>}
      <span>{t('convection.overview.completeCount', {
        done: seats.filter(step => step.state === 'completed').length, total: seats.length,
      })}</span>
    </div>
    <ol className="conv-round-progress__seats" aria-label={t('convection.page.speakerOrder')}>
      {seats.map(step => {
        const agent = agents.find(item => item.id === step.agentId);
        const name = agent?.name ?? step.agentId;
        const tone = step.state === 'speaking' ? 'working' : step.state === 'completed' ? 'success' : undefined;
        const status = step.state === 'waiting' && plan.steps[plan.currentStepIndex] === step ? t('convection.plan.next')
          : t(`convection.seat.${step.state}`);
        return <li key={`${selected}:${step.agentId}`} className="conv-round-progress__seat" data-agent-id={step.agentId} data-state={step.state}
          aria-current={step.state === 'speaking' ? 'step' : undefined} title={`${name} · ${status}`}>
          <span className="conv-round-progress__identity">
            <AgentAvatar agent={agent} className="conv-seats__avatar" fallback={name.slice(0, 2)} />
            {tone && <span className="conv-round-progress__lamp" data-work-tone={tone} aria-hidden="true" />}
          </span>
          <span className="conv-round-progress__name">{name}<small>{status}</small></span>
        </li>;
      })}
    </ol>
    {selected === plan.totalRounds && plan.currentStepIndex === plan.steps.length &&
      <p className="conv-overview__hint">{t('convection.plan.waitHost')}</p>}
  </>;
}
