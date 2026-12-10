import { useId, useLayoutEffect, useRef, useState } from 'react';
import { SecondaryPanelHeader } from '../common/SecondaryPanelHeader';
import { useLocale } from '../../i18n/LocaleContext';
import type { Agent, ChatMessage } from '../../types';
import type { InheritedDelegation } from '../../../server/src/shared/monsoon-branch-history.js';
import type { CollaborationActivity } from './collaboration-timeline';
import { MonsoonExternalAssignments, type ExternalAssignmentFocus } from './MonsoonExternalAssignments';
import TeamView from './team/TeamView';
import type { TeamDispatchSelection } from './team/types';
import { useTeam } from './team/useTeam';
import type { CollaborationConnection } from './useMonsoonCollaborationActivity';
import './monsoon-collaboration-workspace.css';

type Channel = 'team' | 'external';
export type CollaborationWorkspaceRequest =
  | { channel?: undefined }
  | { channel: 'team'; focus: TeamDispatchSelection }
  | { channel: 'external'; focus: ExternalAssignmentFocus };

interface Props {
  agent: Agent;
  sessionId: string;
  sessionTitle?: string;
  streaming: boolean;
  messages: readonly ChatMessage[];
  activities: readonly CollaborationActivity[];
  inherited?: readonly InheritedDelegation[];
  connection?: CollaborationConnection;
  teamDispatches: ReadonlyMap<string, TeamDispatchSelection>;
  request?: CollaborationWorkspaceRequest;
  onClose(): void;
}

export function MonsoonCollaborationWorkspace({
  agent, sessionId, sessionTitle, streaming, messages, activities, inherited, connection, teamDispatches, request, onClose,
}: Props) {
  const { t } = useLocale();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [view, setView] = useState<{ channel: Channel; request?: CollaborationWorkspaceRequest }>({ channel: 'team' });
  if (request !== view.request) setView({ request, channel: request?.channel ?? view.channel });
  const open = !!request;
  const teamActive = open && view.channel === 'team';
  const externalActive = open && view.channel === 'external';
  const team = useTeam(agent.id, sessionId, streaming, teamActive);
  const teamPanel = `${heading}-team`;
  const externalPanel = `${heading}-external`;

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!open || !element) return;
    element.showModal();
    return () => element.close();
  }, [open]);

  return <dialog ref={dialog} className="monsoon-collab-workspace secondary-panel" aria-labelledby={heading}
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <SecondaryPanelHeader titleId={heading} title={t('chat.collaboration.overview')}
      context={[agent.name, sessionTitle].filter(Boolean).join(' / ')}
      actions={view.channel === 'team' && <button type="button" className="monsoon-collab-workspace__refresh work-control"
        aria-label={t('chat.collaboration.refresh')} title={t('chat.collaboration.refresh')} onClick={team.reload}>
        <span aria-hidden="true">↻</span>
      </button>}
      closeLabel={t('chat.collaboration.close')} onClose={onClose} />
    <div className="secondary-panel__toolbar">
      <nav className="monsoon-collab-workspace__switch" aria-label={t('chat.collaboration.channels')}>
        {(['team', 'external'] as const).map(channel => <button key={channel} type="button" className="work-control"
          aria-pressed={view.channel === channel} aria-controls={channel === 'team' ? teamPanel : externalPanel}
          onClick={() => setView({ ...view, channel })}>
          {t(`chat.collaboration.channel.${channel}`)}
        </button>)}
      </nav>
    </div>
    <div className="monsoon-collab-workspace__body">
      <div id={teamPanel} className="monsoon-collab-workspace__panel" hidden={view.channel !== 'team'} inert={view.channel !== 'team'}>
        <TeamView agentId={agent.id} mainName={agent.name} sessionId={sessionId} team={team} dispatches={teamDispatches}
          focus={request?.channel === 'team' ? request.focus : undefined} active={teamActive} />
      </div>
      <div id={externalPanel} className="monsoon-collab-workspace__panel" hidden={view.channel !== 'external'} inert={view.channel !== 'external'}>
        <MonsoonExternalAssignments activities={activities} messages={messages} inherited={inherited} connection={connection}
          focus={request?.channel === 'external' ? request.focus : undefined} active={externalActive} />
      </div>
    </div>
  </dialog>;
}
