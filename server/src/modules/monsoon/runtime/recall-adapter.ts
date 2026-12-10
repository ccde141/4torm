import { createRecallCatalog, MemoryRecallSession, executeRecallTool, RECALL_TOOL_NAMES,
  listWorkRecords, readWorkRecord, loadMemoryRecallSettings, type RecallSources,
  type WorkRecallSource } from '../../../engine/shared/memory-recall/index.js';
import type { ContextMessage } from '../../../engine/shared/types.js';
import type { MonsoonEvent, MonsoonTurn, MonsoonTurnSpec } from './turn-contract.js';
import { FileMonsoonSessionRepository } from '../infrastructure/session-repository.js';
import { syncMonsoonRecallRecords } from '../infrastructure/recall-records.js';
import { projectMonsoonContext } from '../application/active-context.js';
import { sessionSourceVersion } from '../domain/session.js';
import { recallSourceMessages, recallWorkInput } from '../application/recall-source.js';

export function monsoonRecallSources(dataDir: string): RecallSources {
  return createRecallCatalog(dataDir, createMonsoonWorkRecallSource(dataDir));
}

export function createMonsoonWorkRecallSource(dataDir: string): WorkRecallSource {
  const sessions = new FileMonsoonSessionRepository(dataDir);
  return {
    sync: (agentId, signal) => syncMonsoonRecallRecords(dataDir, agentId, signal),
    list: async agentId => {
      const records = await listWorkRecords(dataDir, agentId);
      const live = new Map((await sessions.listMetadata(agentId)).map(session => [session.id, session]));
      // Full reads also verify the compact marker and projected summary.
      return records.filter(record => {
        const session = record.sessionId ? live.get(record.sessionId) : undefined;
        return record.agentId === agentId && session?.sourceVersion && record.sourceRevision === session.sourceVersion
          && record.sessionTitle === session.title.slice(0, 200);
      });
    },
    sessionVersion: async (agentId, sessionId) => {
      const session = await sessions.get(agentId, sessionId);
      return session ? sessionSourceVersion(session) : null;
    },
    readOriginal: async (agentId, id, offset, limit) => {
      const current = await readCurrent(agentId, id);
      if (!current) return null;
      let total = 0;
      const selected: string[] = [];
      for (const message of recallSourceMessages(current.session, current.index)) {
        if (message.type === 'compact-marker') continue;
        for (const item of projectMonsoonContext({ messages: [message] })) {
          if (item.role === 'system') continue;
          const text = `${item.role}: ${item.content}${item.toolCalls ? `\n${JSON.stringify(item.toolCalls)}` : ''}\n`;
          const from = Math.max(0, offset - total), to = Math.min(text.length, offset + limit - total);
          if (to > from) selected.push(text.slice(from, to));
          total += text.length;
        }
      }
      return { content: selected.join(''), total };
    },
    read: async (agentId, id) => (await readCurrent(agentId, id))?.document ?? null,
  };

  async function readCurrent(agentId: string, id: string) {
    const document = await readWorkRecord(dataDir, agentId, id);
    if (!document?.sessionId) return null;
    const session = await sessions.get(agentId, document.sessionId);
    if (!session || document.sourceRevision !== sessionSourceVersion(session)
      || document.sessionTitle !== session.title.slice(0, 200)) return null;
    const index = session.messages.findIndex(message => message.id === document.sourceId && message.type === 'compact-marker');
    if (index < 0 || recallWorkInput(session, index).summary !== document.content) return null;
    return { document, session, index };
  }
}
export class MonsoonRecallAdapter {
  private readonly sources: RecallSources;
  private readonly session: MemoryRecallSession;
  private emit?: (event: MonsoonEvent) => void;
  constructor(private readonly spec: MonsoonTurnSpec, private readonly runId: () => string | undefined) {
    this.sources = monsoonRecallSources(spec.dataDir);
    this.session = new MemoryRecallSession(spec.dataDir, spec, this.sources);
  }
  async beforeModel(context: ContextMessage[], signal?: AbortSignal) {
    try { return await this.session.beforeModel(context, this.runId(), { signal, onRecalling: active => {
      if (!signal?.aborted) this.emit?.({ type: 'heartbeat', phase: active ? 'memory-recalling' : 'llm-waiting', elapsed: 0 });
    } }); }
    catch { signal?.throwIfAborted(); console.warn('[memory-recall] RECALL_PREPARATION_FAILED'); return { messages: [], commit: async () => {} }; }
  }
  handles(name: string): boolean { return RECALL_TOOL_NAMES.includes(name as typeof RECALL_TOOL_NAMES[number]); }
  async call(name: string, args: Record<string, string>, signal?: AbortSignal): Promise<string> {
    const settings = name === 'recall_search' && args.query
      ? await loadMemoryRecallSettings(this.spec.dataDir).catch(() => undefined) : undefined;
    return executeRecallTool(this.spec.dataDir, this.spec.agentId, this.sources, name, args,
      { embeddingModel: settings?.embeddingModel, signal });
  }
  wrap(turn: MonsoonTurn): MonsoonTurn {
    return { ...turn,
      chat: async (...args) => {
        this.emit = args[2];
        const result = await turn.chat(...args);
        if (result.content.trim() && !turn.isSuspended()) this.session.startPending();
        return result;
      },
      resume: async (...args) => {
        this.emit = args[1];
        const result = await turn.resume(...args);
        if (result.content.trim() && !turn.isSuspended()) this.session.startPending();
        return result;
      },
    };
  }
}
