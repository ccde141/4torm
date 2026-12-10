export const AGENT_PROMPT_PROFILES = ['rigorous', 'balanced', 'creative'] as const;
export type AgentPromptProfile = typeof AGENT_PROMPT_PROFILES[number];
export const DEFAULT_AGENT_PROMPT_PROFILE: AgentPromptProfile = 'balanced';

export function isAgentPromptProfile(value: unknown): value is AgentPromptProfile {
  return AGENT_PROMPT_PROFILES.some(profile => profile === value);
}
