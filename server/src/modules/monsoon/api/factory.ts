import type { FeatureModule } from '../../../engine/collaboration/contracts.js';
import { MonsoonRuntime } from '../application/runtime.js';
import { MonsoonChatPreparation } from '../application/chat-preparation.js';
import { createMonsoonModule } from './module.js';
import { FileMonsoonRunRepository } from '../infrastructure/run-repository.js';
import { FileMonsoonSessionRepository } from '../infrastructure/session-repository.js';
import { readBranchDelegations, type MonsoonBranchDelegationReader } from '../infrastructure/branch-delegations.js';
import { FileMonsoonTurnJournal } from '../infrastructure/turn-journal.js';
import { FileMonsoonTeamReader } from '../infrastructure/team-reader.js';
import { MonsoonTeamQuery } from '../application/team-query.js';
import { createMonsoonChatPorts } from '../runtime/chat-context-adapter.js';
import { acquireMonsoonSessionLease } from '../runtime/session-lease-adapter.js';
import { MonsoonInputService } from '../application/input-service.js';
import { createMonsoonInputJournalPort } from '../runtime/input-journal-adapter.js';
import {
  createMonsoonTitleGenerator, type MonsoonTitleGenerator,
} from '../runtime/title-adapter.js';
import { MonsoonTurnService } from '../application/turn-service.js';
import { MonsoonAttachmentService } from '../application/attachment-service.js';
import { MonsoonCompactionService } from '../application/compaction-service.js';
import { summarizeMonsoonCompaction } from '../runtime/compaction-summarizer.js';
import { buildMonsoonCompactionContext } from '../runtime/compaction-context.js';
import { createMonsoonExternalSessionPort } from '../runtime/external-session-adapter.js';
import type { MonsoonExternalSessionPort } from '../application/external-session-port.js';
import { withMonsoonToolImages } from './tool-images.js';
import { createMonsoonInputPreview } from '../runtime/current-input.js';
import { MonsoonWorkRecordQuery } from '../application/work-record-query.js';
import { monsoonRecallSources } from '../runtime/recall-adapter.js';
import { loadAgent } from '../../../engine/shared/agent-loader.js';
import type { MonsoonDelegationOwner, MonsoonDelegationPort } from '../application/delegation-port.js';
import type { CollaborationActivityReader } from '../../../engine/collaboration/activity.js';
import { MonsoonRunnerAdapter } from '../runtime/runner-adapter.js';

export interface MonsoonFeatureOptions {
  dataDir: string;
  delegation?: MonsoonDelegationPort;
  collaborationActivity?: CollaborationActivityReader;
  branchDelegations?: MonsoonBranchDelegationReader;
}

export interface MonsoonFeature {
  module: FeatureModule;
  runtime: MonsoonRuntime;
  chat: MonsoonChatPreparation;
  sessions: FileMonsoonSessionRepository;
  journal: FileMonsoonTurnJournal;
  teams: MonsoonTeamQuery;
  input: MonsoonInputService;
  title: MonsoonTitleGenerator;
  turns: MonsoonTurnService;
  externalSessions: MonsoonExternalSessionPort;
  delegationSource: {
    model(owner: MonsoonDelegationOwner): Promise<string | undefined>;
    title(owner: MonsoonDelegationOwner): Promise<string | undefined>;
  };
}

export function createMonsoonFeature(options: MonsoonFeatureOptions): MonsoonFeature {
  const runs = new FileMonsoonRunRepository(options.dataDir);
  const sessions = new FileMonsoonSessionRepository(options.dataDir, options.branchDelegations);
  const runner = new MonsoonRunnerAdapter(undefined, options.delegation);
  const runtime = new MonsoonRuntime(runs, acquireMonsoonSessionLease, undefined, runner);
  const journal = new FileMonsoonTurnJournal(options.dataDir);
  const teams = new MonsoonTeamQuery(new FileMonsoonTeamReader(options.dataDir));
  const input = new MonsoonInputService(
    sessionId => runtime.get(sessionId), createMonsoonInputJournalPort(options.dataDir),
  );
  const chat = new MonsoonChatPreparation(options.dataDir, runtime, createMonsoonChatPorts());
  const turns = new MonsoonTurnService({ chat, runtime, sessions, journal,
    hasHistoricalRun: async (sessionId, runId) => Boolean(await runs.getRun(sessionId, runId)) });
  const title = createMonsoonTitleGenerator(options.dataDir);
  return {
    module: withMonsoonToolImages(createMonsoonModule(runtime, teams, runs, sessions, turns,
      { sessions, journal, collaborationActivity: options.collaborationActivity,
        readBranchDelegations: (agentId, sessionId) => readBranchDelegations(options.dataDir, agentId, sessionId),
        workRecords: new MonsoonWorkRecordQuery(monsoonRecallSources(options.dataDir),
        async agentId => Boolean(await loadAgent(options.dataDir, agentId))),
        preview: createMonsoonInputPreview(options.dataDir,
        sessionId => runtime.get(sessionId)?.getCurrentInput?.()) },
      new MonsoonAttachmentService(options.dataDir, sessions), input, title,
      new MonsoonCompactionService(options.dataDir, sessions, summarizeMonsoonCompaction,
        undefined, buildMonsoonCompactionContext)), options.dataDir, sessions),
    runtime, sessions, journal, teams, input, chat,
    title,
    turns,
    externalSessions: createMonsoonExternalSessionPort(options.dataDir),
    delegationSource: {
      async model({ agentId, sessionId }) {
        const active = runtime.get(sessionId);
        if (active?.getAgentId() === agentId) {
          const effective = runner.effectiveModel(active);
          if (effective) return effective;
        }
        const session = await sessions.get(agentId, sessionId);
        if (!session) return;
        return session.model || (await loadAgent(options.dataDir, agentId))?.model;
      },
      async title({ agentId, sessionId }) {
        return (await sessions.get(agentId, sessionId))?.title;
      },
    },
  };
}
