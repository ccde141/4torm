import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { CoordinatorOrganization } from '../engine/collaboration/agent-gateway.js';
import { isCollaborationFeatureId } from '../engine/collaboration/contracts.js';
import { atomicWriteFile } from '../engine/shared/atomic-io.js';
import { frameworkError } from '../engine/shared/framework-error.js';
import { readProviderDocument } from '../model-runtime/config/provider-store.js';
import { modelHistoryRevision } from '../model-runtime/config/provider-revisions.js';

export type CoordinatorAvailability = 'unconfigured' | 'unknown' | 'online' | 'offline';
type Binding = { revision: string } & ({ modelKey: string } | { agentId: string });
interface CoordinatorBinding {
  target: FeatureCoordinatorTarget;
  modelKey?: string;
  key?: string;
  bindingRevision?: string;
}

export interface FeatureCoordinatorTarget {
  feature: string;
  instructions: string;
  actions: readonly string[];
  monsoonObservationOnly?: boolean;
  monsoonQueries?: readonly string[];
  monsoonQueryGuard?(tool: string, input: unknown): boolean;
  resourceForAction?(tool: string): ((input: unknown) => string | undefined | Promise<string | undefined>) | undefined;
  organize?: CoordinatorOrganization;
  title?: string;
}

export class FeatureCoordinatorSettings {
  private readonly targets = new Map<string, FeatureCoordinatorTarget>();
  private readonly health = new Map<string, { key: string; state: 'online' | 'offline'; at: number }>();
  private readonly file: string;
  private writes = Promise.resolve();

  constructor(private readonly dataDir: string, targets: readonly FeatureCoordinatorTarget[],
    private readonly now = Date.now) {
    this.file = path.join(dataDir, 'delegation', 'coordinators.json');
    for (const target of targets) {
      if (!isCollaborationFeatureId(target.feature) || this.targets.has(target.feature)) {
        throw coordinatorError('DELEGATION_TARGET_INVALID', 'validation', '委托目标的功能区标识无效或重复');
      }
      this.targets.set(target.feature, { ...target, actions: [...target.actions] });
    }
  }

  features(): string[] { return [...this.targets.keys()]; }

  actions(feature: string): ReadonlySet<string> { return new Set(this.targets.get(feature)?.actions); }
  monsoonQueries(feature: string) {
    const queries = this.targets.get(feature)?.monsoonQueries;
    return queries ? new Set(queries) : undefined;
  }
  monsoonQueryGuard(feature: string, tool: string, input: unknown): boolean {
    return this.targets.get(feature)?.monsoonQueryGuard?.(tool, input) ?? true;
  }

  resourceForAction(feature: string, tool: string) { return this.targets.get(feature)?.resourceForAction?.(tool); }

  organization(feature: string): CoordinatorOrganization | undefined { return this.targets.get(feature)?.organize; }

  async resolve(feature: string): Promise<CoordinatorBinding> {
    const target = this.requireTarget(feature);
    const binding = (await this.read()).get(feature);
    // Old Agent bindings require an explicit model selection, and are preserved until edited.
    if (!binding || !('modelKey' in binding)) return { target };
    const modelKey = binding.modelKey;
    const revision = await this.modelRevision(modelKey);
    return { target, modelKey, bindingRevision: binding.revision, key: revision ? `${binding.revision}:${revision}` : undefined };
  }

  async status(feature: string) {
    const current = await this.resolve(feature);
    return {
      feature,
      title: current.target.title ?? feature,
      modelKey: current.modelKey ?? null,
      availability: this.availability(current),
    };
  }

  async bind(feature: string, modelKey: string | null) {
    this.requireTarget(feature);
    const write = this.writes.catch(() => {}).then(async () => {
      if (modelKey !== null && !await this.modelRevision(modelKey)) {
        throw coordinatorError('DELEGATION_MODEL_INVALID', 'validation', '请选择已登记的推理模型');
      }
      const bindings = await this.read();
      const previous = bindings.get(feature);
      if (modelKey === null) bindings.delete(feature);
      else if (!previous || !('modelKey' in previous) || previous.modelKey !== modelKey) {
        bindings.set(feature, { modelKey, revision: randomUUID() });
      }
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      await atomicWriteFile(this.file, JSON.stringify(Object.fromEntries(bindings), null, 2));
    });
    this.writes = write;
    await write;
    return this.status(feature);
  }

  observe(feature: string, key: string, state: 'online' | 'offline', at = this.now()) {
    const current = this.health.get(feature);
    if (current && current.at > at) return;
    this.health.set(feature, { key, state, at });
  }

  availability(current: CoordinatorBinding): CoordinatorAvailability {
    if (!current.modelKey) return 'unknown';
    const evidence = this.health.get(current.target.feature);
    if (!current.key || evidence?.key !== current.key) return 'unknown';
    // Without a new transport observation, an old refusal cannot permanently grant the fallback.
    if (evidence.state === 'offline' && this.now() - evidence.at >= 60_000) return 'unknown';
    return evidence.state;
  }

  private requireTarget(feature: string): FeatureCoordinatorTarget {
    const target = this.targets.get(feature);
    if (!target) throw coordinatorError('DELEGATION_TARGET_UNAVAILABLE', 'not_found', '此功能区尚未接入委托');
    return target;
  }

  private async modelRevision(modelKey: string) {
    if (!validModelKey(modelKey)) return undefined;
    const separator = modelKey.indexOf(':');
    const providerId = modelKey.slice(0, separator);
    const modelId = modelKey.slice(separator + 1);
    const provider = (await readProviderDocument(this.dataDir)).providers.find(item => item.id === providerId);
    return provider?.models?.includes(modelId) ? modelHistoryRevision(provider, modelId) : undefined;
  }

  private async read(): Promise<Map<string, Binding>> {
    try {
      const raw: unknown = JSON.parse(await fs.readFile(this.file, 'utf-8'));
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('invalid coordinator document');
      const entries = Object.entries(raw);
      if (entries.some(([feature, value]) => !isCollaborationFeatureId(feature) || !validBinding(value))) {
        throw new Error('invalid coordinator binding');
      }
      return new Map(entries);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Map();
      throw coordinatorError('DELEGATION_SETTINGS_INVALID', 'io', '统筹配置无法读取，原配置已保留');
    }
  }
}

function validModelKey(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 1024 && /^[^:\s]+:[^\r\n\t]+$/.test(value)
    && value.trim() === value;
}

function validBinding(value: unknown): value is Binding {
  if (!value || typeof value !== 'object') return false;
  const record = value as { revision?: unknown; modelKey?: unknown; agentId?: unknown };
  return typeof record.revision === 'string' && record.revision.length > 0
    && (Object.hasOwn(record, 'modelKey') ? validModelKey(record.modelKey) : typeof record.agentId === 'string');
}

export function coordinatorError(code: string, kind: 'io' | 'validation' | 'not_found' | 'conflict', message: string) {
  return frameworkError({ code, kind, message, source: 'delegation.coordinator', retryable: false });
}
