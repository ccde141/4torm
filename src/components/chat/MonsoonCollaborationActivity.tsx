import { useLocale } from '../../i18n/LocaleContext';
import type { CollaborationActivity } from './collaboration-timeline';
import './monsoon-collaboration-activity.css';

export function MonsoonCollaborationActivity({ activity, status, objective, onOpen }: {
  activity: CollaborationActivity;
  status?: CollaborationActivity['stage'];
  objective?: string;
  onOpen(): void;
}) {
  const { t } = useLocale();
  const stage = status ?? activity.stage;
  return <div className="monsoon-collaboration" data-stage={stage} data-collaboration-id={activity.collaborationId}>
    <div className="monsoon-collaboration__identity">
      <ActivityRoute activity={activity} />
      {objective && <span className="monsoon-collaboration__objective" title={objective}>{objective}</span>}
      <strong className="monsoon-collaboration__stage">{t(`chat.collaboration.${stage}`)}</strong>
    </div>
    <button type="button" className="monsoon-collaboration__open work-control" aria-haspopup="dialog" onClick={onOpen}>
      {t('chat.collaboration.record')}
    </button>
  </div>;
}

export function ActivityRoute({ activity }: { activity: CollaborationActivity }) {
  const { t } = useLocale();
  const actorLabel = (actor: CollaborationActivity['source']) => actor.role === 'agent' ? actor.title
    : t(`chat.collaboration.actor.${actor.role}`, { area: actor.title });
  const source = actorLabel(activity.source);
  const target = actorLabel(activity.target);
  return <span className="monsoon-collaboration__route" aria-label={t('chat.collaboration.route', { source, target })}>
      {source} <span aria-hidden="true">→</span> {target}
    </span>;
}
