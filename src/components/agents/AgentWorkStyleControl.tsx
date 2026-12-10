import { useRef, useState } from 'react';
import { AGENT_PROMPT_PROFILES, DEFAULT_AGENT_PROMPT_PROFILE,
  type AgentPromptProfile } from '../../../server/src/shared/agent-prompt-profile';
import { useLocale } from '../../i18n/LocaleContext';
import { updateAgentConfig } from '../../store/agent';
import type { Agent } from '../../types';

export default function AgentWorkStyleControl({ agent, onSaved }: {
  agent: Agent;
  onSaved: (agentId: string, profile: AgentPromptProfile) => void;
}) {
  const { t } = useLocale();
  const [pending, setPending] = useState<AgentPromptProfile>();
  const [saved, setSaved] = useState<AgentPromptProfile>();
  const [error, setError] = useState('');
  const saving = useRef(false);
  const persisted = agent.config?.promptProfile ?? DEFAULT_AGENT_PROMPT_PROFILE;
  const selected = pending ?? persisted;

  const select = async (profile: AgentPromptProfile) => {
    if (saving.current || profile === persisted) return;
    saving.current = true;
    setPending(profile);
    setError('');
    setSaved(undefined);
    try {
      await updateAgentConfig(agent.id, { promptProfile: profile }, undefined, {}, true);
      onSaved(agent.id, profile);
      setSaved(profile);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(undefined);
      saving.current = false;
    }
  };

  return <div className="agent-detail__work-style">
    <div className="agent-detail__work-style-heading">
      <h3>{t('config.promptProfile')}</h3>
      <span role="status">{pending ? t('config.saving') : saved === persisted ? t('config.saved') : ''}</span>
    </div>
    <div className="agent-detail__work-style-choices" role="group" aria-label={t('config.promptProfile')}
      aria-busy={Boolean(pending)}>
      {AGENT_PROMPT_PROFILES.map(profile => <button key={profile} type="button" className="work-control"
        aria-pressed={selected === profile} aria-disabled={Boolean(pending)}
        onClick={() => void select(profile)}>{t(`config.promptProfile.${profile}`)}</button>)}
    </div>
    {error && <p className="agent-detail__work-style-error" role="alert">
      {t('config.promptProfile.saveFailed', { error })}</p>}
  </div>;
}
