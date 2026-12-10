import { createHash } from 'node:crypto';
import { commitBulletinOps, commitBulletinRevert, readBulletin, readBulletinHistory,
  type BulletinEntry, type BulletinOp, type BulletinChange } from '../../../engine/cyclone/bulletin.js';
import { withExistingWorkshop } from '../../../engine/cyclone/workshop-store.js';
import { frameworkError } from '../../../engine/shared/framework-error.js';
import type { CycloneWorkshopService } from './workshop-service.js';

const MAX_ENTRIES = 60;
const MAX_TEXT = 1_200;
type AgentBulletinSource = 'agent' | 'supervisor';

export class CycloneAgentBulletinService {
  constructor(
    private readonly dataDir: string,
    private readonly workshops: CycloneWorkshopService,
  ) {}

  async read(workshopId: string, limit = 20, cursor?: string) {
    await this.workshops.require(workshopId);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_ENTRIES) throw invalid();
    const board = await readBulletin(this.dataDir, workshopId);
    return page(board.entries, limit, cursor);
  }

  async history(workshopId: string, limit = 20, cursor?: string) {
    await this.workshops.require(workshopId);
    const changes = await readBulletinHistory(this.dataDir, workshopId);
    return page(changes.reverse(), limit, cursor);
  }

  post(workshopId: string, text: string, agentId: string, source: AgentBulletinSource = 'agent'): Promise<{ entry: BulletinEntry }> {
    return withExistingWorkshop(this.dataDir, workshopId, async () => {
      if (!text.trim() || text.length > MAX_TEXT) throw invalid();
      const author = authorFor(agentId, source);
      const { bulletin, changes } = await commitBulletinOps(this.dataDir, workshopId, [{ op: 'add', text }], author);
      const entry = bulletin.entries.find(item => item.id === changes[0]?.entryId);
      if (!entry) throw bulletinError(
        'CYCLONE_BULLETIN_APPEND_CONFLICT', 'conflict', '公告未确认写入，请读取当前公告板');
      return { entry };
    });
  }

  update(workshopId: string, operations: BulletinOp[], agentId: string, source: AgentBulletinSource) {
    return withExistingWorkshop(this.dataDir, workshopId, async () => {
      const { changes } = await commitBulletinOps(this.dataDir, workshopId, operations, authorFor(agentId, source));
      return receipt(changes);
    });
  }

  revert(workshopId: string, sequence: number, agentId: string, source: AgentBulletinSource, expectedLatestSequence?: number) {
    return withExistingWorkshop(this.dataDir, workshopId, async () => {
      const { changes } = await commitBulletinRevert(this.dataDir, workshopId, sequence,
        authorFor(agentId, source), expectedLatestSequence);
      return receipt(changes);
    });
  }
}

function authorFor(agentId: string, source: AgentBulletinSource): string {
  return source === 'supervisor' ? '工作室主管' : `Agent:${agentId}`;
}

function page<T>(entries: T[], limit: number, cursor?: string) {
  const revision = createHash('sha256').update(JSON.stringify(entries)).digest('hex');
  const offset = cursor === undefined ? 0 : parseCursor(cursor, revision);
  const items = entries.slice(offset, offset + limit);
  const next = offset + items.length;
  return { revision, total: entries.length, items,
    ...(next < entries.length ? { nextCursor: `${revision}:${next}` } : {}) };
}

function receipt(changes: BulletinChange[]) {
  return { status: 'completed' as const, changes: changes.map(({ seq, kind, entryId, revertOf }) => ({
    sequence: seq, kind, entryId, ...(revertOf === undefined ? {} : { revertOf }),
  })) };
}

function parseCursor(cursor: string, revision: string): number {
  const match = /^([a-f0-9]{64}):(0|[1-9]\d*)$/.exec(cursor);
  if (!match || !Number.isSafeInteger(Number(match[2]))) throw invalid();
  if (match[1] !== revision) throw bulletinError(
    'CYCLONE_BULLETIN_CHANGED', 'conflict', '公告板已变化，请从第一页重新读取');
  return Number(match[2]);
}

function invalid() {
  return bulletinError('CYCLONE_BULLETIN_AGENT_INPUT_INVALID', 'validation',
    '气旋公告参数无效');
}

function bulletinError(code: string, kind: 'validation' | 'conflict', message: string) {
  return frameworkError({ code, kind, message, source: 'cyclone.agent-bulletin',
    retryable: false });
}
