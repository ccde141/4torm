import { SessionRunner, type SessionRunnerOpts } from '../../../engine/conversation/session-runner.js';
import { SessionTeams } from '../../../engine/conversation/team/registry.js';
import { teamToolDefs } from '../../../engine/conversation/team/tools.js';
import { AgentCollaborationTools } from '../../../engine/conversation/agent-collaboration-tools.js';
import { buildVirtualToolDefs } from '../../../engine/conversation/virtual-tools.js';
import { buildBackgroundExecutionToolDefs } from '../../../engine/shared/background-execution-tools.js';
import { buildMemoryToolDefs } from '../../../engine/shared/agent-memory.js';
import { FRAMEWORK_TOOLS } from '../../../tools/framework/catalog.js';
import type { MonsoonTurn, MonsoonTurnSpec } from './turn-contract.js';
import { monsoonCompactionTransform } from './automatic-compaction.js';
import { createMonsoonTeamDeliveryEvidence } from './team-delivery-evidence.js';
import { MonsoonExecutionTrace } from './execution-trace.js';
import { MonsoonRecallAdapter } from './recall-adapter.js';
import { recallToolDefs, drainRecallWorkers } from '../../../engine/shared/memory-recall/index.js';
import type { MonsoonDelegationPort } from '../application/delegation-port.js';
import { createMonsoonDelegationHandoff, WAIT_DELEGATION } from './delegation-handoff.js';

/** The only Monsoon dependency on the former shared runner. */
export class MonsoonRunnerAdapter {
  private readonly teams = new SessionTeams();
  private readonly options = new WeakMap<MonsoonTurn, SessionRunnerOpts>();
  private readonly recalls = new WeakMap<MonsoonTurn, MonsoonRecallAdapter>();
  private readonly dataDirectories = new Set<string>();

  constructor(
    private readonly loadCollaboration: typeof AgentCollaborationTools.load
      = AgentCollaborationTools.load,
    private readonly delegation?: MonsoonDelegationPort,
  ) {}

  effectiveModel(turn: MonsoonTurn): string | undefined {
    return this.options.get(turn)?.model;
  }

  create(spec: MonsoonTurnSpec): MonsoonTurn {
    const trace = new MonsoonExecutionTrace();
    const options = runnerOptions(spec, trace);
    const recall = new MonsoonRecallAdapter(spec, () => trace.position()?.runId);
    options.internalInbox = (context, signal) => recall.beforeModel(context, signal);
    const delegation = this.delegation;
    if (delegation) options.reportHandoff = () => createMonsoonDelegationHandoff(
      delegation, spec.dataDir, { agentId: spec.agentId, sessionId: spec.sessionId },
    );
    const runner = recall.wrap(trace.wrap(new SessionRunner(options)));
    this.options.set(runner, options);
    this.recalls.set(runner, recall);
    this.dataDirectories.add(spec.dataDir);
    return runner;
  }

  async ready(turn: MonsoonTurn): Promise<void> {
    const options = this.options.get(turn);
    if (!options?.sessionId) throw new Error('MONSOON_TURN_UNKNOWN');
    const team = await this.teams.extension(options, createMonsoonTeamDeliveryEvidence(
      options.dataDir, options.agentId, options.sessionId,
    ));
    const identity = {
      agentId: options.agentId, sessionId: options.sessionId, role: 'monsoon',
    } as const;
    const reserved = reservedNames();
    let collaboration = await this.loadCollaboration(identity, reserved);
    const recall = this.recalls.get(turn)!;
    const memory = recallToolDefs();
    const extensionDefinitions = [...team.definitions, ...collaboration.runtimeDefinitions, ...memory];
    const guideDefinitions = [...team.definitions, ...collaboration.definitions, ...memory];
    let version = JSON.stringify(collaboration.definitions);
    options.extension = {
      definitions: extensionDefinitions,
      guideDefinitions,
      createHandoff: team.createHandoff,
      silentTools: team.silentTools,
      ...(this.delegation ? { interruptibleWaitTools: [WAIT_DELEGATION], refresh: async (signal?: AbortSignal) => {
        const next = await this.loadCollaboration({ ...identity, signal }, reserved);
        const nextVersion = JSON.stringify(next.definitions);
        if (nextVersion === version) return false;
        collaboration = next;
        version = nextVersion;
        extensionDefinitions.splice(0, extensionDefinitions.length, ...team.definitions, ...next.runtimeDefinitions, ...memory);
        guideDefinitions.splice(0, guideDefinitions.length, ...team.definitions, ...next.definitions, ...memory);
        return true;
      } } : {}),
      call: (name, args, signal) => recall.handles(name) ? recall.call(name, args, signal) : collaboration.handles(name)
        ? collaboration.call(name, args, signal)
        : team.call(name, args, signal),
    };
  }

  stopTeam(sessionId: string): boolean { return this.teams.stop(sessionId); }
  async shutdown(): Promise<void> {
    await Promise.all([...this.dataDirectories].map(drainRecallWorkers));
    this.dataDirectories.clear();
    await this.teams.shutdown();
  }
}

function reservedNames(): string[] {
  return [
    ...FRAMEWORK_TOOLS,
    ...buildVirtualToolDefs(true, {
      allowFrameworkStatus: true,
    }),
    ...buildBackgroundExecutionToolDefs(),
    ...buildMemoryToolDefs(),
    ...teamToolDefs(),
  ].map(definition => definition.name);
}

function runnerOptions(spec: MonsoonTurnSpec, trace: MonsoonExecutionTrace): SessionRunnerOpts {
  return { ...spec, mainAgent: true, collaborationRole: 'monsoon',
    llmTransform: monsoonCompactionTransform(spec, {}, () => trace.position()) };
}
