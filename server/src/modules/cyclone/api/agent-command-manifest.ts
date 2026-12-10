import type { ModuleMethodManifest } from '../../../engine/collaboration/contracts.js';

export const commandId = { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$' };
export const commandLabel = { type: 'string', minLength: 1, maxLength: 2_000 };
export const commandFlag = { type: 'boolean' };

/** Expose an existing workroom command with a bounded, explicit Agent input schema. */
export function withAgentCommand(method: ModuleMethodManifest, name: string, description: string,
  required: string[], properties: Record<string, unknown>): ModuleMethodManifest {
  return {
    ...method,
    audiences: [...method.audiences, 'agent'],
    agentTool: { name, description },
    inputSchema: { type: 'object', additionalProperties: false, required, properties },
  };
}

export function completedAgentCommand<T extends object>(audience: string, result: T) {
  return audience === 'agent' ? { ...result, status: 'completed' as const } : result;
}
