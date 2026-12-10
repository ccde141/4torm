import { frameworkCapabilityToolName } from '../../shared/framework-capability.js';
import type { AgentCapabilityConfig } from './agent-gateway.js';
import { COLLABORATION_FEATURES, isCollaborationFeatureId, type CollaborationFeature } from './contracts.js';
import type { CollaborationRouter } from './router.js';

const TIDE = frameworkCapabilityToolName('tide');
const GROUP_FEATURES = ['tide', 'convection', 'cyclone', 'tradewind'] as const;

/** Monsoon exposes its own run facts independently of the selected workspace grants. */
export function enabledAgentFeatures(agent: AgentCapabilityConfig,
  router: CollaborationRouter): Set<CollaborationFeature> {
  const registered = router.registeredFeatures();
  if (agent.toolMode === 'all') return new Set(registered);

  const selected = new Set(agent.tools);
  const enabled = new Set(groupFeatures(router).filter(feature => selected.has(frameworkCapabilityToolName(feature))));
  for (const { feature, definition } of router.listAgentTools()) {
    if (selected.has(definition.name)) enabled.add(feature);
  }
  return new Set(registered.filter(feature => feature === 'monsoon' || enabled.has(feature)));
}

/** Older selected configs stored individual Tide actions; any one meant the Tide card was enabled. */
export function tideEnabled(agent: AgentCapabilityConfig, router: CollaborationRouter): boolean {
  if (agent.toolMode === 'all' || agent.tools.includes(TIDE)) return true;
  const selected = new Set(agent.tools);
  return router.listAgentTools().some(binding => binding.feature === 'tide'
    && selected.has(binding.definition.name));
}

function groupEnabled(agent: AgentCapabilityConfig, router: CollaborationRouter,
  feature: string): boolean {
  if (!groupFeatures(router).includes(feature)) return false;
  return feature === 'tide' ? tideEnabled(agent, router)
    : agent.toolMode === 'all' || agent.tools.includes(frameworkCapabilityToolName(feature));
}

export function allowsAgentAction(
  agent: AgentCapabilityConfig, router: CollaborationRouter,
  feature: string, tool: string,
): boolean {
  return agent.toolMode === 'all' || agent.tools.includes(tool)
    || groupEnabled(agent, router, feature);
}

export function allowsCoordinationTool(
  agent: AgentCapabilityConfig, router: CollaborationRouter,
  tool: string, input?: unknown,
): boolean {
  const exposed = agent.toolMode === 'all' || agent.tools.includes(tool)
    || router.registeredFeatures().some(feature => groupEnabled(agent, router, feature));
  if (!exposed || input === undefined) return exposed;
  const feature = featureOf(input);
  // Let the tool parser report malformed arguments before any port is called.
  return !isCollaborationFeatureId(feature) || enabledAgentFeatures(agent, router).has(feature);
}

function groupFeatures(router: CollaborationRouter): readonly string[] {
  return [...GROUP_FEATURES, ...router.registeredFeatures().filter(feature =>
    !COLLABORATION_FEATURES.some(builtIn => builtIn === feature))];
}

function featureOf(input: unknown): unknown {
  return input && typeof input === 'object' && !Array.isArray(input)
    ? (input as Record<string, unknown>).feature : undefined;
}
