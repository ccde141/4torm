/** Per-conversation UI preference, independent of the model used by an active run. */
const key = (id: string) => `4torm:session-model:${id}`;
const choices = new Map<string, string>();
export function readSessionModelPreference(id: string): string | undefined {
  try { return choices.get(id) || localStorage.getItem(key(id)) || undefined; }
  catch { return choices.get(id); }
}

export function readSessionModel(id: string, saved: string, agentModel: string): string {
  return readSessionModelPreference(id) || saved || agentModel;
}
export function writeSessionModel(id: string, model: string): void {
  choices.set(id, model);
  try { localStorage.setItem(key(id), model); } catch { /* In-memory preference remains available. */ }
}
export function forgetSessionModel(id: string): void {
  choices.delete(id);
  try { localStorage.removeItem(key(id)); } catch { /* Storage may be disabled. */ }
}
