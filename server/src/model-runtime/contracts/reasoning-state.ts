const HISTORY_POLICIES = ['auto', 'omit', 'reasoning', 'reasoning_content', 'reasoning_details'] as const;
export type HistoryPolicy = typeof HISTORY_POLICIES[number];
export const REASONING_TEXT_FIELDS = ['reasoning_content', 'reasoning', 'thinking'] as const;
export type ReasoningTextField = typeof REASONING_TEXT_FIELDS[number];

export function isHistoryPolicy(value: unknown): value is HistoryPolicy {
  return HISTORY_POLICIES.some(policy => policy === value);
}

/** Internal provenance, never a provider request field. No credentials or endpoint URLs. */
export interface ModelHistoryState {
  providerId: string;
  model: string;
  revision: string;
  chainId: string;
  /** The field used by this response on its original Chat Completions connection. */
  reasoningField?: ReasoningTextField;
}

export function readModelHistoryState(value: unknown): ModelHistoryState | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  const keys = ['providerId', 'model', 'revision', 'chainId'] as const;
  if (!keys.every(key => typeof record[key] === 'string' && record[key].length > 0 && record[key].length <= 500)) return undefined;
  const state = Object.fromEntries(keys.map(key => [key, record[key]])) as unknown as ModelHistoryState;
  const field = REASONING_TEXT_FIELDS.find(name => name === record.reasoningField);
  return field ? { ...state, reasoningField: field } : state;
}
