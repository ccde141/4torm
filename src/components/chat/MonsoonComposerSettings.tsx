import { MONSOON_COLLABORATION_MODES, type MonsoonCollaborationMode } from '../../../server/src/shared/monsoon-collaboration.js';
import { useLocale } from '../../i18n/LocaleContext';
import { MonsoonModelSelect, MonsoonToolbarSelect } from './MonsoonModelSelect';
import type { useSessionList } from './useSessionList';

interface Props {
  models: readonly { key: string; label: string }[];
  model: string;
  onChangeModel(model: string): void;
  collaborationKey?: string;
  sessions: Pick<ReturnType<typeof useSessionList>, 'collaborationMode' | 'collaborationSaving'
    | 'collaborationModeReady' | 'collaborationSaveError'>;
  modeLocked: boolean;
  onChangeMode(mode: MonsoonCollaborationMode): void;
}

export function MonsoonComposerSettings({ models, model, onChangeModel, collaborationKey, sessions,
  modeLocked, onChangeMode }: Props) {
  const { t } = useLocale();
  const disabledReason = sessions.collaborationSaving ? t('chat.collaboration.modeSaving')
    : !sessions.collaborationModeReady ? t('chat.collaboration.modeLoading')
      : modeLocked ? t('chat.collaboration.modeBusy') : undefined;
  if (!collaborationKey && models.length === 0) return null;
  return <div className="monsoon-composer-settings">
    {collaborationKey && <div className="monsoon-collaboration-mode">
      <MonsoonToolbarSelect key={collaborationKey} label={t('chat.collaboration.mode')} value={sessions.collaborationMode}
        options={MONSOON_COLLABORATION_MODES.map(key => ({ key, label: t(`chat.collaboration.mode.${key}`),
          description: t(`chat.collaboration.description.${key}`) }))}
        disabled={!!disabledReason} disabledReason={disabledReason} onChange={onChangeMode} />
      {sessions.collaborationSaving && <span className="monsoon-mode-feedback" role="status">{disabledReason}</span>}
      {sessions.collaborationSaveError && <span className="monsoon-mode-feedback monsoon-mode-error" role="alert"
        title={sessions.collaborationSaveError}>{t('chat.collaboration.modeSaveFailed')}</span>}
    </div>}
    {!!models.length && <MonsoonModelSelect models={models} value={model} onChange={onChangeModel}
      label={t('chat.page.selectModel')} />}
  </div>;
}
