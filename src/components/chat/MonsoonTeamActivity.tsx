import { useLocale } from '../../i18n/LocaleContext';
import type { TeamActivity } from '../../types';
import { formatTimestamp } from '../../utils/time';
import './monsoon-collaboration-activity.css';

const stageText = {
  dispatched: ['已派发任务', 'Work assigned'],
  reported: ['已收到回报', 'Report received'],
  injected: ['回报已加入上下文', 'Report added to context'],
  acknowledged: ['已确认回报', 'Report acknowledged'],
  reviewed: ['已记录回报判断', 'Report reviewed'],
};

const outcomeText: Record<string, [string, string]> = {
  failed: ['执行失败', 'Failed'],
  aborted: ['已中止', 'Stopped'],
  crashed: ['异常中断', 'Interrupted'],
};

const reviewText: Record<string, [string, string]> = {
  accepted: ['目标已达成', 'Goal met'],
  continue: ['需要继续', 'More work needed'],
  blocked: ['受阻', 'Blocked'],
};

const stageRank = { dispatched: 0, reported: 1, injected: 2, acknowledged: 3, reviewed: 4 };

export function MonsoonTeamActivity({ event, activities, onOpen }: {
  event: TeamActivity;
  activities?: readonly TeamActivity[];
  onOpen?(): void;
}) {
  const { locale, t } = useLocale();
  const english = locale === 'en-US';
  const latest = activities?.reduce((current, item) =>
    stageRank[item.stage] >= stageRank[current.stage] ? item : current, event) ?? event;
  const memberName = event.memberName ?? activities?.find(item => item.memberName)?.memberName ?? event.memberId;
  const failure = (activities ?? [event]).findLast(item => item.outcome && Object.hasOwn(outcomeText, item.outcome))?.outcome;
  const labels = (failure ? outcomeText[failure] : undefined)
    ?? (latest.decision && Object.hasOwn(reviewText, latest.decision) ? reviewText[latest.decision] : undefined)
    ?? stageText[latest.stage];
  return <aside className="monsoon-collaboration monsoon-team-event" data-stage={latest.stage}
    data-member-id={event.memberId} data-run-id={event.runId} data-outcome={failure}>
    <div className="monsoon-collaboration__identity">
      <span className="monsoon-collaboration__route">
        {english ? 'Assignment' : '派工'} · {memberName}
      </span>
      {event.preview && <span className="monsoon-collaboration__objective" title={event.preview}>{event.preview}</span>}
      <strong className="monsoon-collaboration__stage" aria-live={activities ? 'polite' : undefined}>{labels[english ? 1 : 0]}</strong>
    </div>
    {!onOpen && <time dateTime={event.timestamp}>{formatTimestamp(event.timestamp)}</time>}
    {onOpen && <button type="button" className="monsoon-collaboration__open work-control" aria-haspopup="dialog" onClick={onOpen}>
      {t('chat.collaboration.record')}
    </button>}
  </aside>;
}
