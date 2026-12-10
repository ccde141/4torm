import { frameworkError } from '../shared/framework-error.js';
import { frameworkCapabilityToolName } from '../../shared/framework-capability.js';
import type {
  CollaborationSnapshot,
  AgentToolBinding,
  AgentToolDefinition,
  CollaborationActor,
  CollaborationFeature,
  CollaborationPermission,
  ModuleCall,
  ModuleMethodKind,
  ObservationQueryInput,
  OperationIdentity,
} from './contracts.js';
import { AgentToolOutput, isCollaborationFeatureId } from './contracts.js';
import type { CollaborationRouter } from './router.js';
import {
  coordinationToolDefinitions,
  invokeCoordinationTool,
  isCoordinationTool,
} from './coordination-tools.js';
import { allowsAgentAction, allowsCoordinationTool, enabledAgentFeatures } from './capability-access.js';
import { isDelegationResourceId, readDelegationOptions, readDelegationScope,
  type DelegationActionOptions, type DelegationScope } from './delegation-scope.js';
import { isSessionDelegationOwner, type DelegationOwner, type FeatureDelegationOwner } from '../delegation/public.js';
export type { DelegationAccess, DelegationScope } from './delegation-scope.js';

export interface AgentCapabilityConfig {
  toolMode: 'all' | 'selected';
  tools: string[];
}

export type AgentCapabilityCall = ModuleCall;

interface AgentIdentity {
  agentId: string;
  sessionId?: string;
  signal?: AbortSignal;
}

interface DelegationGrant {
  feature: CollaborationFeature;
  scope: DelegationScope;
  actions: readonly string[];
  allowAdminister?: true;
}

export type DelegationSourceActions = (owner: FeatureDelegationOwner) => Promise<ReadonlySet<string> | null>;

/** The runner attaches this role outside the model's tool arguments. */
export type AgentCollaborationIdentity = AgentIdentity & (
  { role?: 'monsoon' } | {
    role: 'coordinator';
    coordinatorFeature: CollaborationFeature;
    delegationId: string;
    generation: number;
    delegationOwner: DelegationOwner;
    delegationScope: DelegationScope;
    delegationActions?: readonly string[];
    delegationAdminister?: boolean;
    assertCurrent(): Promise<void>;
    reserveResourceCreation?(): Promise<void>;
    bindCreatedResource?(resourceId: string): Promise<void>;
    onOperation?(feature: CollaborationFeature, operation: OperationIdentity): Promise<void>;
  }
);
type CoordinatorIdentity = Extract<AgentCollaborationIdentity, { role: 'coordinator' }>;

export type CoordinatorAvailability = 'unconfigured' | 'offline' | 'online' | 'unknown';
export const START_DELEGATION_TOOL = 'start_delegation';

export interface CoordinatorOrganization {
  readonly unscopedQueries: readonly string[];
  readonly interventions?: readonly string[];
  readonly lookups?: readonly { readonly action: string; input(resourceId: string): unknown }[];
  readonly create?: { readonly action: string; resourceId(result: unknown, meta?: unknown): string | undefined };
}

export interface AgentDelegationPort {
  readonly features: readonly CollaborationFeature[];
  readonly tools: readonly AgentToolDefinition[];
  availability(feature: CollaborationFeature): Promise<CoordinatorAvailability>;
  coordinatorActions?(feature: CollaborationFeature): ReadonlySet<string>;
  coordinatorResource?(feature: CollaborationFeature, tool: string):
    ((input: unknown) => string | undefined | Promise<string | undefined>) | undefined;
  monsoonQueries?(feature: CollaborationFeature): ReadonlySet<string> | undefined;
  monsoonQueryGuard?(feature: CollaborationFeature, tool: string, input: unknown): boolean;
  coordinatorOrganization?(feature: CollaborationFeature): CoordinatorOrganization | undefined;
  invoke(tool: string, input: unknown, identity: AgentCollaborationIdentity, grant?: DelegationGrant): Promise<unknown>;
  invokeFor?(tool: string, input: unknown, owner: DelegationOwner, signal?: AbortSignal,
    grant?: DelegationGrant, recipient?: DelegationOwner): Promise<unknown>;
}

interface AgentCollaborationGuideCatalog {
  catalog: AgentToolDefinition[];
  withheldFeatures: CollaborationFeature[];
  observationOnlyFeatures?: CollaborationFeature[];
}

type AgentReader = (agentId: string) => Promise<AgentCapabilityConfig | null>;
type AgentMethodAccess = Pick<ReturnType<CollaborationRouter['agentAccess']>, 'kind' | 'permission'>;
type DirectRoute = 'observation' | 'withheld' | 'direct';

export class AgentCollaborationGateway {
  constructor(
    private readonly router: CollaborationRouter,
    private readonly readAgent: AgentReader,
    private readonly delegation?: AgentDelegationPort,
    private readonly monsoonObservationOnly: ReadonlySet<CollaborationFeature> = new Set(),
    private readonly sourceActions?: DelegationSourceActions,
  ) {
    const reserved = new Set(coordinationToolDefinitions().map(tool => tool.name));
    for (const tool of delegation?.tools ?? []) {
      if (reserved.has(tool.name)) throw gatewayError(
        'COORDINATION_TOOL_DUPLICATE', 'conflict', '委托工具名称已由中心协调工具或委托工具占用',
      );
      reserved.add(tool.name);
    }
    if (router.listAgentTools().some(binding => reserved.has(binding.definition.name))) {
      throw gatewayError(
        'COORDINATION_TOOL_DUPLICATE', 'conflict', '功能模组占用了中心协调工具名称',
      );
    }
  }

  async invoke(
    call: AgentCapabilityCall,
    identity: AgentCollaborationIdentity,
  ): Promise<unknown> {
    if (identity.role === 'coordinator' && identity.coordinatorFeature !== call.feature) throw capabilityDisabled();
    const agent = identity.role === 'coordinator' ? undefined : await this.requireAgent(identity);
    const access = this.router.agentAccess(call.feature, call.method);
    const organization = identity.role === 'coordinator' && identity.delegationScope.access === 'organize'
      ? this.delegation?.coordinatorOrganization?.(call.feature) : undefined;
    const create = organization?.create?.action === access.tool ? organization.create : undefined;
    let delegationAdminister = false;
    if (identity.role === 'coordinator') {
      await identity.assertCurrent();
      const actions = await this.coordinatorBindings(identity);
      if (!actions.some(binding => binding.method === call.method)) throw capabilityDisabled();
      const targetResource = create ? undefined
        : await this.delegation?.coordinatorResource?.(call.feature, access.tool)?.(call.input);
      const discovery = targetResource === undefined && organization?.unscopedQueries.includes(access.tool) && isObservation(access);
      await identity.assertCurrent();
      const resourceId = identity.delegationScope.resourceId;
      const candidateLookup = organization?.lookups?.some(lookup => lookup.action === access.tool) && isObservation(access);
      if (!discovery && !create && ((resourceId !== undefined && targetResource !== resourceId)
        || ((access.permission === 'intervene' || access.permission === 'administer') && (!resourceId || !targetResource))
        || (organization && !resourceId && !candidateLookup))) {
        throw capabilityDisabled();
      }
      if (create && (resourceId || !identity.reserveResourceCreation || !identity.bindCreatedResource)) throw capabilityDisabled();
      if (identity.delegationAdminister && resourceId && targetResource === resourceId) {
        delegationAdminister = await this.hasFullFeatureGrant(identity.delegationOwner, call.feature);
        await identity.assertCurrent();
      }
    } else {
      const route = await this.currentDirectRoute(call.feature, identity);
      if (route === 'observation' && (!this.directObservation(call.feature, access.tool, access, identity)
        || this.delegation?.monsoonQueryGuard?.(call.feature, access.tool, call.input) === false)) throw gatewayError(
        'MONSOON_FEATURE_OBSERVATION_ONLY', 'permission', '季风在该功能区仅可查询，配置须通过已授权的功能区委托',
      );
      if (!agent || route === 'withheld' || !allowsAgentAction(agent, this.router, call.feature, access.tool)) throw capabilityDisabled();
    }
    identity.signal?.throwIfAborted();
    const result = await this.router.invoke(call, {
      actor: { type: 'agent', id: identity.agentId, actingAs: 'human' }, audience: 'agent',
      enabledFeatures: new Set<CollaborationFeature>([call.feature]),
      permissions: new Set<CollaborationPermission>(['observe', access.permission]),
      ...(delegationAdminister && { delegationAdminister }),
      requestId: identity.sessionId ?? `agent:${identity.agentId}`,
      signal: identity.signal,
    }, identity.role === 'coordinator' && create ? identity.reserveResourceCreation : undefined);
    if (identity.role === 'coordinator' && create) {
      const resourceId = result instanceof AgentToolOutput ? create.resourceId(result.value, result.meta) : create.resourceId(result);
      if (!isDelegationResourceId(resourceId)) throw gatewayError('DELEGATION_RESOURCE_UNCONFIRMED', 'conflict',
        '新建动作已返回，资源标识尚未核实。请查证已有结果，勿重复创建');
      await identity.bindCreatedResource?.(resourceId);
    }
    if (identity.role === 'coordinator' && identity.onOperation && access.outputMode === 'operation') {
      // Record a verified downstream effect even if the caller was superseded while it settled.
      const { operationId, runId } = (result instanceof AgentToolOutput ? result.value : result) as OperationIdentity;
      await identity.onOperation(call.feature, { operationId, runId });
    }
    return result;
  }

  async tools(identity: AgentCollaborationIdentity): Promise<AgentToolDefinition[]> {
    if (identity.role === 'coordinator') return (await this.coordinatorBindings(identity)).map(binding => binding.definition);
    const agent = await this.requireAgent(identity);
    const coordinated = await this.coordinatedFeatures(identity);
    const features = [...enabledAgentFeatures(agent, this.router)];
    return [
      ...(features.length ? coordinationToolDefinitions(features).filter(tool =>
        allowsCoordinationTool(agent, this.router, tool.name)) : []),
      ...this.directToolDefinitions(identity, coordinated, agent),
      ...this.delegationTools(agent, identity, coordinated),
    ];
  }

  catalog(): AgentToolDefinition[] {
    return [...coordinationToolDefinitions(this.router.registeredFeatures()), ...this.router.listAgentTools().map(binding => binding.definition),
      ...structuredClone(this.delegation?.tools ?? [])];
  }

  async guideCatalog(identity: AgentCollaborationIdentity): Promise<AgentCollaborationGuideCatalog> {
    if (identity.role === 'coordinator') return {
      catalog: await this.tools(identity),
      withheldFeatures: this.router.registeredFeatures().filter(feature => feature !== identity.coordinatorFeature),
    };
    const coordinated = await this.coordinatedFeatures(identity);
    const features = this.router.registeredFeatures();
    return {
      withheldFeatures: [...coordinated].filter(feature => this.directRoute(feature, identity, true) === 'withheld'),
      observationOnlyFeatures: features.filter(feature => this.isObservationOnly(feature, identity)),
      catalog: [...coordinationToolDefinitions(features), ...this.directToolDefinitions(identity, coordinated),
        ...structuredClone(this.delegation?.tools ?? [])],
    };
  }

  async delegationActions(feature: CollaborationFeature, identity: AgentCollaborationIdentity,
    scope: DelegationScope, options: DelegationActionOptions = {}): Promise<ReadonlySet<string>> {
    const owner = sessionOwner(identity);
    return owner ? this.delegationActionsFor(feature, owner, scope, options) : new Set();
  }

  async delegationActionsFor(feature: CollaborationFeature, owner: DelegationOwner,
    scope: DelegationScope, options: DelegationActionOptions = {}): Promise<ReadonlySet<string>> {
    const allows = await this.delegationAccess(owner);
    if (!allows) return new Set();
    const bindings = this.delegationBindings(feature, allows, scope, options);
    const hasAction = (match: (access: ReturnType<CollaborationRouter['agentAccess']>) => boolean) =>
      bindings.some(binding => match(this.router.agentAccess(feature, binding.method)));
    if ((scope.access === 'configure' && !hasAction(access => access.kind === 'command'))
      || (options.allowExecution && !hasAction(access => access.permission === 'execute' || access.permission === 'intervene'))
      || (options.allowCreate && !hasAction(access => access.tool === this.delegation?.coordinatorOrganization?.(feature)?.create?.action))
      || (options.allowAdminister && !hasAction(access => access.permission === 'administer')
        && !await this.hasFullFeatureGrant(owner, feature))) {
      return new Set();
    }
    return new Set(bindings.map(binding => binding.definition.name));
  }

  async delegationActionAdditions(feature: CollaborationFeature, owner: DelegationOwner, scope: DelegationScope,
    requested: Pick<DelegationActionOptions, 'allowExecution' | 'allowAdminister'>): Promise<readonly string[]> {
    const options = readDelegationOptions(requested, scope);
    const granted = await this.delegationActionsFor(feature, owner, scope, options);
    if (!granted.size) throw unavailableDelegationTool();
    return this.router.listAgentTools().filter(binding => binding.feature === feature && granted.has(binding.definition.name))
      .filter(binding => {
        const { permission } = this.router.agentAccess(feature, binding.method);
        return (options.allowAdminister && permission === 'administer')
          || (options.allowExecution && (permission === 'execute' || permission === 'intervene'));
      }).map(binding => binding.definition.name);
  }

  async invokeDelegation(tool: string, input: unknown, owner: DelegationOwner,
    signal?: AbortSignal, recipient?: DelegationOwner): Promise<unknown> {
    const port = this.delegation;
    if (!port?.tools.some(definition => definition.name === tool) || !await this.delegationAccess(owner)
      || (recipient && (tool !== START_DELEGATION_TOOL || !await this.delegationAccess(recipient)))) {
      throw unavailableDelegationTool();
    }
    signal?.throwIfAborted();
    const invoke = (grant?: DelegationGrant) => {
      if (!recipient && isSessionDelegationOwner(owner)) {
        return port.invoke(tool, input, { ...owner, role: 'monsoon', signal }, grant);
      }
      if (!port.invokeFor) throw unavailableDelegationTool();
      return port.invokeFor(tool, input, owner, signal, grant, recipient);
    };
    if (tool !== START_DELEGATION_TOOL) return invoke();
    const feature = targetFeature(input);
    const scope = readDelegationScope(input);
    const options = readDelegationOptions(input, scope);
    if (!feature || !await this.targetAvailable(feature)) throw unavailableDelegationTool();
    const actions = await this.delegationActionsFor(feature, owner, scope, options);
    if (!actions.size) throw unavailableDelegationTool();
    signal?.throwIfAborted();
    return invoke({ feature, scope, actions: [...actions], ...(options.allowAdminister && { allowAdminister: true }) });
  }

  async canDispatchFor(owner: DelegationOwner, feature: CollaborationFeature, tool: string, targetResourceId?: string): Promise<boolean> {
    if (isSessionDelegationOwner(owner)) {
      if (!isDelegationResourceId(targetResourceId)) return false;
      return (await this.delegationActionsFor(feature, owner,
        { access: 'organize', resourceId: targetResourceId }, { allowExecution: true })).has(tool);
    }
    if (!this.router.listAgentTools().some(binding => binding.feature === feature && binding.definition.name === tool)) return false;
    return Boolean((await this.delegationAccess(owner))?.(feature, tool));
  }

  async dispatchFor(owner: DelegationOwner, feature: CollaborationFeature, tool: string, input: unknown,
    targetResourceId?: string): Promise<unknown> {
    if (!await this.canDispatchFor(owner, feature, tool, targetResourceId)) throw capabilityDisabled();
    const binding = this.router.resolveAgentTool(tool);
    if (binding.feature !== feature) throw capabilityDisabled();
    if (isSessionDelegationOwner(owner)
      && await this.delegation?.coordinatorResource?.(feature, tool)?.(input) !== targetResourceId) throw capabilityDisabled();
    const { permission } = this.router.agentAccess(feature, binding.method);
    return this.router.invoke({ feature, method: binding.method, input }, {
      actor: participantActor(owner), audience: !isSessionDelegationOwner(owner) && owner.actor.type === 'system' ? 'internal' : 'agent',
      requestId: isSessionDelegationOwner(owner) ? owner.sessionId : owner.scopeId,
      enabledFeatures: new Set([feature]), permissions: new Set(['observe', permission]),
    });
  }

  async canStartDelegation(feature: CollaborationFeature, identity: AgentCollaborationIdentity,
    scope: DelegationScope = { access: 'inspect' }): Promise<boolean> {
    return await this.isCoordinated(feature, identity) && !!(await this.delegationActions(feature, identity, scope)).size;
  }

  async canUseFeatureAction(feature: CollaborationFeature, tool: string, identity: AgentCollaborationIdentity): Promise<boolean> {
    if (identity.role === 'coordinator') return false;
    const binding = this.router.listAgentTools().find(item => item.feature === feature && item.definition.name === tool);
    if (!binding) return false;
    const agent = await this.readAgent(identity.agentId);
    if (!agent || !allowsAgentAction(agent, this.router, feature, tool)) return false;
    const route = await this.currentDirectRoute(feature, identity);
    return route === 'direct' || (route === 'observation' &&
      this.directObservation(feature, tool, this.router.agentAccess(feature, binding.method), identity));
  }

  async invokeTool(
    tool: string,
    input: unknown,
    identity: AgentCollaborationIdentity,
  ): Promise<unknown> {
    if (this.delegation?.tools.some(definition => definition.name === tool)) {
      const owner = sessionOwner(identity);
      if (!owner) throw unavailableDelegationTool();
      return this.invokeDelegation(tool, input, owner, identity.signal);
    }
    if (isCoordinationTool(tool)) {
      if (identity.role === 'coordinator') throw capabilityDisabled();
      const agent = await this.requireAgent(identity);
      if (!allowsCoordinationTool(agent, this.router, tool, input)) throw capabilityDisabled();
      return invokeCoordinationTool(this.router, tool, input, {
        actor: { type: 'agent', id: identity.agentId, actingAs: 'human' }, audience: 'agent',
        enabledFeatures: new Set(), permissions: new Set(['observe']),
        requestId: identity.sessionId ?? `agent:${identity.agentId}`, signal: identity.signal,
      });
    }
    if (identity.role === 'coordinator' && !this.delegation?.coordinatorActions?.(identity.coordinatorFeature).has(tool)) {
      throw capabilityDisabled();
    }
    const binding = this.router.resolveAgentTool(tool);
    return this.invoke({ feature: binding.feature, method: binding.method, input }, identity);
  }

  private async requireAgent(identity: AgentCollaborationIdentity): Promise<AgentCapabilityConfig> {
    const agent = await this.readAgent(identity.agentId);
    if (!agent) throw gatewayError('AGENT_NOT_FOUND', 'not_found', 'Agent 不存在');
    return agent;
  }

  private isObservationOnly(feature: CollaborationFeature, identity: AgentCollaborationIdentity): boolean {
    return identity.role === 'monsoon' && this.monsoonObservationOnly.has(feature);
  }

  private directObservation(feature: CollaborationFeature, name: string, access: AgentMethodAccess,
    identity: AgentCollaborationIdentity): boolean {
    const queries = this.isObservationOnly(feature, identity) ? this.delegation?.monsoonQueries?.(feature) : undefined;
    return isObservation(access) && (!queries || queries.has(name));
  }

  private directRoute(feature: CollaborationFeature, identity: AgentCollaborationIdentity, coordinated: boolean): DirectRoute {
    if (this.isObservationOnly(feature, identity)) return 'observation';
    return coordinated ? 'withheld' : 'direct';
  }

  private async currentDirectRoute(feature: CollaborationFeature, identity: AgentCollaborationIdentity): Promise<DirectRoute> {
    if (this.isObservationOnly(feature, identity)) return 'observation';
    return await this.isCoordinated(feature, identity) ? 'withheld' : 'direct';
  }

  private directToolDefinitions(identity: AgentCollaborationIdentity, coordinated: ReadonlySet<CollaborationFeature>,
    agent?: AgentCapabilityConfig): AgentToolDefinition[] {
    return this.router.listAgentTools().flatMap(({ feature, method, definition }) => {
      const route = this.directRoute(feature, identity, coordinated.has(feature));
      if (route === 'withheld' || (agent && !allowsAgentAction(agent, this.router, feature, definition.name))) return [];
      if (route === 'direct') return [definition];
      return this.directObservation(feature, definition.name, this.router.agentAccess(feature, method), identity)
        ? [observationDefinition(definition)] : [];
    });
  }

  private async isCoordinated(feature: CollaborationFeature, identity: AgentCollaborationIdentity): Promise<boolean> {
    return !!sessionOwner(identity) && this.targetAvailable(feature);
  }

  private async targetAvailable(feature: CollaborationFeature): Promise<boolean> {
    if (!this.delegation?.features.includes(feature) || !this.router.registeredFeatures().includes(feature)) return false;
    const state = await this.delegation.availability(feature);
    // Uncertain request liveness does not transfer responsibility to Monsoon.
    return state !== 'unconfigured' && state !== 'offline';
  }

  private async coordinatedFeatures(identity: AgentCollaborationIdentity): Promise<Set<CollaborationFeature>> {
    const features = await Promise.all((this.delegation?.features ?? []).map(async feature =>
      await this.isCoordinated(feature, identity) ? feature : undefined));
    return new Set(features.filter(feature => feature !== undefined));
  }

  private async delegationAccess(owner: DelegationOwner): Promise<((feature: string, tool: string) => boolean) | null> {
    if (isSessionDelegationOwner(owner)) {
      const agent = await this.readAgent(owner.agentId);
      return agent ? (feature, tool) => allowsAgentAction(agent, this.router, feature, tool) : null;
    }
    const actions = await this.sourceActions?.(owner);
    if (!actions) return null;
    const agent = owner.actor.type === 'agent' ? await this.readAgent(owner.actor.id) : undefined;
    if (agent === null) return null;
    return (feature, tool) => actions.has(tool) && (!agent || allowsAgentAction(agent, this.router, feature, tool));
  }

  private async hasFullFeatureGrant(owner: DelegationOwner, feature: CollaborationFeature): Promise<boolean> {
    if (!isSessionDelegationOwner(owner)) return false;
    const agent = await this.readAgent(owner.agentId);
    return agent?.toolMode === 'all' || agent?.tools.includes(frameworkCapabilityToolName(feature)) === true;
  }

  private delegationBindings(feature: CollaborationFeature, allows: (feature: string, tool: string) => boolean, scope?: DelegationScope,
    options: DelegationActionOptions = {}): AgentToolBinding[] {
    if (!this.delegation?.features.includes(feature)) return [];
    const actions = this.delegation.coordinatorActions?.(feature);
    const organization = this.delegation.coordinatorOrganization?.(feature);
    const canControl = scope?.access === 'configure' || scope?.access === 'organize';
    if (!actions?.size || (scope?.access === 'organize' && !organization)
      || (scope?.access === 'configure' && !scope.resourceId)) return [];
    return this.router.listAgentTools().filter(binding => {
      const { name } = binding.definition;
      if (binding.feature !== feature || !actions.has(name) || !allows(feature, name)) return false;
      const access = this.router.agentAccess(feature, binding.method);
      if (organization?.create?.action === name) {
        return scope?.access === 'organize' && options.allowCreate === true
          && !scope.resourceId && access.kind === 'command' && access.permission === 'design';
      }
      const execution = canControl && options.allowExecution && access.kind === 'command'
        && access.permission === 'execute' && access.outputMode === 'operation';
      const intervention = canControl && organization?.interventions?.includes(name) && options.allowExecution
        && access.kind === 'command' && access.permission === 'intervene';
      const administration = canControl && options.allowAdminister && access.kind === 'command' && access.permission === 'administer';
      if ((!allowsCoordinatorMethod(access) && !execution && !intervention && !administration)
        || (scope?.access === 'inspect' && access.kind !== 'query')) return false;
      if (scope?.access === 'organize' && organization?.unscopedQueries.includes(name) && isObservation(access)) return true;
      return (access.kind === 'query' && !scope?.resourceId) || !!this.delegation?.coordinatorResource?.(feature, name);
    });
  }

  private async coordinatorBindings(identity: CoordinatorIdentity): Promise<AgentToolBinding[]> {
    const owner = identity.delegationOwner;
    const scope = identity.delegationScope;
    if (!owner || !scope || (scope.access !== 'inspect' && !identity.delegationActions)) return [];
    const allows = await this.delegationAccess(owner);
    if (!allows) return [];
    const initial = identity.delegationActions && new Set(identity.delegationActions);
    return this.delegationBindings(identity.coordinatorFeature, allows, scope,
      { allowExecution: true, allowCreate: true, allowAdminister: identity.delegationAdminister }).filter(binding =>
      !initial || initial.has(binding.definition.name));
  }

  private delegationTools(agent: AgentCapabilityConfig, identity: AgentCollaborationIdentity,
    coordinated: Set<CollaborationFeature>): AgentToolDefinition[] {
    if (!this.delegation || identity.role !== 'monsoon' || !identity.sessionId) return [];
    const eligible = [...coordinated].filter(feature =>
      this.delegationBindings(feature, (source, tool) => allowsAgentAction(agent, this.router, source, tool)).length > 0);
    return this.delegation.tools.flatMap(tool => {
      if (tool.name !== START_DELEGATION_TOOL) return [structuredClone(tool)];
      if (!eligible.length) return [];
      const start = structuredClone(tool);
      const properties = start.parameters.properties;
      if (properties && typeof properties === 'object') {
        Object.assign(properties, { feature: { type: 'string', enum: eligible } });
      }
      return [start];
    });
  }

  async snapshot(
    query: ObservationQueryInput,
    identity: AgentCollaborationIdentity,
  ): Promise<CollaborationSnapshot> {
    if (identity.role === 'coordinator') throw capabilityDisabled();
    const agent = await this.requireAgent(identity);
    return this.router.snapshot(query, {
      actor: { type: 'agent', id: identity.agentId, actingAs: 'human' }, audience: 'agent',
      enabledFeatures: enabledAgentFeatures(agent, this.router),
      permissions: new Set(['observe']),
      requestId: identity.sessionId ?? `agent:${identity.agentId}`, signal: identity.signal,
    });
  }
}

function sessionOwner(identity: AgentCollaborationIdentity) {
  return identity.role === 'monsoon' && identity.sessionId
    ? { agentId: identity.agentId, sessionId: identity.sessionId } : undefined;
}

export function participantActor(owner: DelegationOwner): CollaborationActor {
  if (isSessionDelegationOwner(owner)) return { type: 'agent', id: owner.agentId, actingAs: 'human' };
  const { type, id } = owner.actor;
  return type === 'system' ? { type, id, actingAs: 'system' } : { type, id, actingAs: 'human' };
}

function allowsCoordinatorMethod({ kind, permission }: { kind: ModuleMethodKind; permission: CollaborationPermission }): boolean {
  return isObservation({ kind, permission }) || (kind === 'command' && permission === 'design');
}

function isObservation({ kind, permission }: AgentMethodAccess): boolean {
  return kind === 'query' && permission === 'observe';
}

function observationDefinition(definition: AgentToolDefinition): AgentToolDefinition {
  const capability = definition.frameworkCapability;
  if (!capability) return definition;
  return { ...definition, frameworkCapability: {
    id: capability.id, title: capability.title, actionGuide: capability.actionGuide,
    route: '用于只读查看状态和记录、定位目标与核验交付。采取动作时使用获准的功能区委托。',
    guidance: '通过当前开放的查询查看状态、结构和运行记录。将需要推进的目标交给功能区统筹。',
  } };
}

function targetFeature(input: unknown): CollaborationFeature | undefined {
  const value = input && typeof input === 'object' && 'feature' in input ? input.feature : undefined;
  return isCollaborationFeatureId(value) ? value : undefined;
}

function unavailableDelegationTool() {
  return gatewayError('DELEGATION_TOOL_UNAVAILABLE', 'permission', '当前会话无法调用此委托工具');
}

function capabilityDisabled() {
  return gatewayError('CAPABILITY_DISABLED', 'permission', '当前 Agent 未启用此框架能力');
}

let configuredGateway: AgentCollaborationGateway | null = null;

export function configureAgentCollaborationGateway(gateway: AgentCollaborationGateway): void {
  if (configuredGateway) throw gatewayError(
    'COLLABORATION_GATEWAY_DUPLICATE', 'conflict', 'Agent 中心协作网关重复初始化',
  );
  configuredGateway = gateway;
}

export function invokeAgentCollaboration(
  call: AgentCapabilityCall,
  identity: AgentCollaborationIdentity,
): Promise<unknown> {
  if (!configuredGateway) throw gatewayError(
    'COLLABORATION_GATEWAY_UNAVAILABLE', 'internal', 'Agent 中心协作网关尚未初始化',
  );
  return configuredGateway.invoke(call, identity);
}

export function readAgentCollaborationSnapshot(
  query: ObservationQueryInput,
  identity: AgentCollaborationIdentity,
): Promise<CollaborationSnapshot> {
  if (!configuredGateway) throw gatewayError(
    'COLLABORATION_GATEWAY_UNAVAILABLE', 'internal', 'Agent 中心协作网关尚未初始化',
  );
  return configuredGateway.snapshot(query, identity);
}

export function readAgentCollaborationTools(
  identity: AgentCollaborationIdentity,
): Promise<AgentToolDefinition[]> {
  if (!configuredGateway) throw gatewayError(
    'COLLABORATION_GATEWAY_UNAVAILABLE', 'internal', 'Agent 中心协作网关尚未初始化',
  );
  return configuredGateway.tools(identity);
}

export function readAgentCollaborationCatalog(): AgentToolDefinition[] {
  if (!configuredGateway) throw gatewayError(
    'COLLABORATION_GATEWAY_UNAVAILABLE', 'internal', 'Agent 中心协作网关尚未初始化',
  );
  return configuredGateway.catalog();
}

export function readAgentCollaborationGuideCatalog(
  identity: AgentCollaborationIdentity,
): Promise<AgentCollaborationGuideCatalog> {
  if (!configuredGateway) throw gatewayError(
    'COLLABORATION_GATEWAY_UNAVAILABLE', 'internal', 'Agent 中心协作网关尚未初始化',
  );
  return configuredGateway.guideCatalog(identity);
}

export function invokeAgentCollaborationTool(
  tool: string,
  input: unknown,
  identity: AgentCollaborationIdentity,
): Promise<unknown> {
  if (!configuredGateway) throw gatewayError(
    'COLLABORATION_GATEWAY_UNAVAILABLE', 'internal', 'Agent 中心协作网关尚未初始化',
  );
  return configuredGateway.invokeTool(tool, input, identity);
}

function gatewayError(
  code: string,
  kind: 'not_found' | 'permission' | 'conflict' | 'internal',
  message: string,
) {
  return frameworkError({ code, kind, message, source: 'collaboration.agent-gateway', retryable: false });
}
