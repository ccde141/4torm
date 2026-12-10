import { StatusBadge, type OperationalTone } from '../../../components/common/ControlPrimitives';
import { useLocale } from '../../../i18n/LocaleContext';
import type { Agent } from '../../../types';
import { formatTimestamp } from '../../../utils/time';
import { formatConvectionUsage } from './convection-token-usage';
import type { ConvectionRoomSummary } from './useConvectionConferenceFeed';

interface Props {
  room: ConvectionRoomSummary;
  agents: ReadonlyArray<Pick<Agent, 'id' | 'name'>>;
  disconnected: boolean;
}

export function ConvectionRoomDetails({ room, agents, disconnected }: Props) {
  const { t, locale } = useLocale();
  const plan = room.runPlan;
  const current = plan?.steps[plan.currentStepIndex];
  const speaker = (current?.state === 'speaking' || current?.state === 'waiting')
    ? agents.find(agent => agent.id === current.agentId)?.name : undefined;
  const round = plan && plan.state !== 'paused' && plan.totalRounds > 1
    ? t('convection.rooms.round', { round: plan.roundIndex, rounds: plan.totalRounds }) : undefined;
  const members = room.participantAgentIds.length;
  let label = t('convection.overview.idle', { count: members });
  let tone: OperationalTone = 'idle';
  if (disconnected) {
    label = t('convection.rooms.syncing');
    tone = 'attention';
  } else if (room.activeRound?.round === 'chair') {
    label = t('convection.rooms.chairReplying');
    tone = 'working';
  } else if (plan?.state === 'paused') {
    const remaining = plan.steps.slice(plan.currentStepIndex).filter(step => step.state === 'waiting').length;
    label = t('convection.overview.paused', { count: remaining });
    tone = 'attention';
  } else if (plan?.state === 'pause_pending') {
    const pausing = t('convection.rooms.pausing');
    label = speaker ? `${pausing} · ${speaker}` : pausing;
    tone = 'attention';
  } else if (plan || room.activeRound?.round === 'public') {
    label = speaker
      ? t(current?.state === 'speaking' ? 'convection.page.speakerSpeaking' : 'convection.page.speakerPreparing', { agent: speaker })
      : t('convection.rooms.discussing');
    tone = 'working';
  }
  const updatedAt = formatTimestamp(room.updatedAt);
  const usage = formatConvectionUsage(room.publicLatestTokenUsage, room.tokenEstimate, locale,
    room.publicModelUsage, room.publicCurrentInput, 'public');
  return <>
    <span className="conv__session-card-meta conv__room-progress">
      <StatusBadge tone={tone} className="conv__room-status">
        <span className="conv__room-overflow" title={label}>{label}</span>
      </StatusBadge>
      {round && !disconnected && <span className="conv__room-round">{round}</span>}
    </span>
    <span className="conv__session-card-meta">
      {updatedAt && <time className="conv__room-time conv__room-overflow" dateTime={room.updatedAt}
        title={t('convection.rooms.updatedAt', { time: formatTimestamp(room.updatedAt, true) })}>{updatedAt}</time>}
      <span className="conv__session-card-tokens" title={usage.title}>{usage.compactLabel}</span>
    </span>
  </>;
}
