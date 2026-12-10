import { createDelegationStore } from './store.js';
import { snapshot } from './state.js';
import type { DelegationRecord } from './types.js';

/** Public read-only port for human coordinator views. Callers must authorize the
 * target and participant features. Never acknowledges reports or starts a turn. */
export function createDelegationObservation(dataDir: string) {
  const store = createDelegationStore(dataDir);
  return {
    async list(feature: string): Promise<DelegationRecord[]> {
      const records = await Promise.all((await store.ids()).map(id => store.read(id)));
      return records.filter(record => record?.feature === feature).map(record => snapshot(record!))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
    },
    async read(feature: string, id: string): Promise<DelegationRecord | null> {
      const record = await store.read(id);
      return record?.feature === feature ? snapshot(record) : null;
    },
  };
}
