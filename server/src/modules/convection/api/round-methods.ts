import type {
  ModuleMethodHandler, ModuleMethodManifest,
} from '../../../engine/collaboration/contracts.js';
import { frameworkError } from '../../../engine/shared/framework-error.js';
import type {
  ConvectionRoundService,
  StartDiscussionRoundInput,
} from '../application/round-service.js';
import type { ConvectionRunPlanInput } from '../domain/run-plan.js';

const identifier = { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$' };
export const roundInputSchema = {
  type: 'object', additionalProperties: false, required: ['sessionId'],
  properties: {
    sessionId: identifier, round: { type: 'string', enum: ['public', 'chair'] },
    message: { type: 'string', maxLength: 20_000 },
    plan: { type: 'object', additionalProperties: false, required: ['mode'], properties: {
      mode: { type: 'string', enum: ['single', 'round', 'multi'] },
      speakerIds: { type: 'array', minItems: 1, uniqueItems: true, items: identifier },
      rounds: { type: 'integer', minimum: 1, maximum: 5 },
    } },
  },
};

export function convectionRoundManifests(): ModuleMethodManifest[] {
  return [{
    id: 'startDiscussion', kind: 'command', permission: 'execute',
    audiences: ['agent', 'internal'],
    agentTool: {
      name: 'start_discussion',
      description: '启动一个已有对流会议的发言轮次，并返回可由协作总览跟踪的运行句柄。',
    },
    inputSchema: roundInputSchema,
    output: { mode: 'operation' },
  }];
}

export function convectionRoundHandlers(
  rounds: ConvectionRoundService,
): Record<string, ModuleMethodHandler> {
  return {
    startDiscussion: {
      parse: parseDiscussionRoundInput,
      invoke: async (_context, input) => {
        const receipt = await rounds.start(input as StartDiscussionRoundInput);
        return {
          operationId: receipt.sessionId, sessionId: receipt.sessionId,
          round: receipt.round, runId: receipt.runId, startedAt: receipt.startedAt,
        };
      },
    },
  };
}

export function parseDiscussionRoundInput(value: unknown): StartDiscussionRoundInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidInput();
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some(key => !['sessionId', 'round', 'message', 'plan'].includes(key))) {
    throw invalidInput();
  }
  const round = record.round ?? 'public';
  if (round !== 'public' && round !== 'chair') throw invalidInput();
  let message: string | undefined;
  if (record.message !== undefined) {
    if (typeof record.message !== 'string' || record.message.length > 20_000) throw invalidInput();
    message = record.message.trim() || undefined;
  }
  const plan = record.plan === undefined ? undefined : parsePlan(record.plan);
  if ((!message && !plan) || (round === 'chair' && plan)) throw invalidInput();
  return { sessionId: id(record.sessionId), round, ...(message ? { message } : {}), ...(plan ? { plan } : {}) };
}

function id(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/.test(value)) {
    throw invalidInput();
  }
  return value;
}

function parsePlan(value: unknown): ConvectionRunPlanInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidInput();
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some(key => !['mode', 'speakerIds', 'rounds'].includes(key))) throw invalidInput();
  const { mode, rounds } = record;
  if (mode !== 'single' && mode !== 'round' && mode !== 'multi') throw invalidInput();
  if (rounds !== undefined && (typeof rounds !== 'number' || !Number.isInteger(rounds)
    || (mode === 'multi' ? rounds < 2 || rounds > 5 : rounds !== 1))) throw invalidInput();
  let speakerIds: string[] | undefined;
  if (record.speakerIds !== undefined) {
    if (!Array.isArray(record.speakerIds) || !record.speakerIds.length) throw invalidInput();
    speakerIds = record.speakerIds.map(id);
    if (new Set(speakerIds).size !== speakerIds.length || (mode === 'single' && speakerIds.length !== 1)) throw invalidInput();
  }
  return { mode, ...(speakerIds ? { speakerIds } : {}), ...(typeof rounds === 'number' ? { rounds } : {}) };
}

function invalidInput(): never {
  throw frameworkError({ code: 'CONVECTION_ROUND_INPUT_INVALID', kind: 'validation',
    message: '对流轮次参数无效', source: 'convection.rounds', retryable: false });
}
