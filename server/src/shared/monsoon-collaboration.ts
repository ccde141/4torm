export const MONSOON_COLLABORATION_MODES = ['single', 'subagents', 'cross-area'] as const;

export type MonsoonCollaborationMode = typeof MONSOON_COLLABORATION_MODES[number];

export const DEFAULT_MONSOON_COLLABORATION_MODE: MonsoonCollaborationMode = 'single';

export function isMonsoonCollaborationMode(value: unknown): value is MonsoonCollaborationMode {
  return MONSOON_COLLABORATION_MODES.some(mode => mode === value);
}
