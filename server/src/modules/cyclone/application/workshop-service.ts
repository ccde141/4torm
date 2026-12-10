import fs from 'node:fs/promises';
import { openHostDirectory } from '../../../services/host-directory-opener.js';
import { frameworkError } from '../../../engine/shared/framework-error.js';
import {
  applyBulletinOps,
  readBulletin,
  readBulletinHistory,
  revertBulletinChange,
  type BulletinOp,
} from '../../../engine/cyclone/bulletin.js';
import { loadRoom, tryAcquireRoomLock } from '../../../engine/cyclone/room-store.js';
import { generateSeatDuty } from '../../../engine/cyclone/seat-duty.js';
import { addSeat, loadSeat, tryAcquireSeatLock, withWorkshopSeatMutation } from '../../../engine/cyclone/seat-store.js';
import { listWorkshopDispatches } from '../../../engine/cyclone/dispatch-store.js';
import { tryAcquireSupervisorLock } from '../../../engine/cyclone/supervisor-store.js';
import { loadAgent } from '../../../engine/shared/agent-loader.js';
import {
  createWorkshop,
  createWorkshopDraft,
  deleteWorkshop,
  listWorkshops,
  loadWorkshop,
  renameWorkshop,
  publishWorkshop,
  setChair,
  workshopWorkspace,
} from '../infrastructure/workshop-store.js';
import {
  loadWorkshopOrganization,
  saveWorkshopOrganization,
} from '../../../engine/cyclone/organization/organization-store.js';
import type { CycloneChangeFeed } from './change-feed.js';
import type { SeatHistorySource } from '../../../engine/cyclone/seat-history.js';

export interface CreateWorkshopInput { title?: string; chairAgentId?: string }
export type WorkshopBulletinOperation = BulletinOp;
export interface AddWorkshopSeatInput {
  workshopId: string;
  agentId: string;
  title?: string;
  rolePrompt?: string;
  duty?: string;
  overrideAgentRole?: boolean;
}

function conversationPreview(messages: Array<{ role?: string; content: string }>): string | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.role === 'tool' || !message.content?.trim()) continue;
    const content = message.content.trim();
    return content.length > 200 ? `${content.slice(0, 200)}…` : content;
  }
  return undefined;
}

export class CycloneWorkshopService {
  constructor(
    private readonly dataDir: string,
    private readonly changes?: CycloneChangeFeed,
    private readonly withIdleExecutions?: <T>(workshopId: string, action: () => Promise<T>) => Promise<T>,
  ) {}

  list() { return listWorkshops(this.dataDir); }

  async require(workshopId: string) {
    const workshop = await loadWorkshop(this.dataDir, workshopId);
    if (!workshop) throw workshopNotFound(workshopId);
    return workshop;
  }

  async create(input: CreateWorkshopInput) {
    const workshop = await createWorkshop(this.dataDir, input);
    this.changes?.publish(workshop.id, 'workshop', workshop.id);
    return workshop;
  }

  createDraft(input: CreateWorkshopInput) { return createWorkshopDraft(this.dataDir, input); }

  async publish(workshopId: string) {
    await publishWorkshop(this.dataDir, workshopId);
    this.changes?.publish(workshopId, 'workshop', workshopId);
  }

  discard(workshopId: string) { return deleteWorkshop(this.dataDir, workshopId); }

  async rename(workshopId: string, title: string): Promise<void> {
    await this.require(workshopId);
    await renameWorkshop(this.dataDir, workshopId, title);
    this.changes?.publish(workshopId, 'workshop', workshopId);
  }

  async remove(workshopId: string): Promise<void> {
    const remove = () => withWorkshopSeatMutation(this.dataDir, workshopId, async () => {
      const workshop = await this.require(workshopId);
      const releases: Array<() => void> = [];
      const claim = (release: (() => void) | null) => {
        if (!release) throw workshopBusy();
        releases.push(release);
      };
      try {
        claim(tryAcquireSupervisorLock(this.dataDir, workshopId));
        for (const seatId of workshop.seatIds) claim(tryAcquireSeatLock(workshopId, seatId));
        for (const roomId of workshop.roomIds) claim(tryAcquireRoomLock(workshopId, roomId));
        if ((await listWorkshopDispatches(this.dataDir, workshopId)).some(item =>
          ['queued', 'running', 'awaiting_human'].includes(item.status))) throw workshopBusy();
        await deleteWorkshop(this.dataDir, workshopId);
        this.changes?.publish(workshopId, 'workshop', workshopId);
      } finally { releases.reverse().forEach(release => release()); }
    });
    return this.withIdleExecutions ? this.withIdleExecutions(workshopId, remove) : remove();
  }

  async chair(workshopId: string, chairAgentId: string) {
    await this.require(workshopId);
    if (chairAgentId && !await loadAgent(this.dataDir, chairAgentId)) throw frameworkError({
      code: 'CYCLONE_WORKSHOP_CHAIR_NOT_FOUND', kind: 'validation',
      message: '会议助理 Agent 不存在或已删除', source: 'cyclone.workshops', retryable: false,
    });
    const workshop = await setChair(this.dataDir, workshopId, chairAgentId);
    if (!workshop) throw workshopNotFound(workshopId);
    this.changes?.publish(workshopId, 'workshop', workshopId);
    return workshop.chairAgentId;
  }

  async addSeat(input: AddWorkshopSeatInput, notify = true) {
    await this.require(input.workshopId);
    const { workshopId, ...options } = input;
    const seat = await addSeat(this.dataDir, workshopId, options);
    if (notify) this.changes?.publish(workshopId, 'workshop', workshopId);
    return seat;
  }

  generateDuty(input: { agentId: string; title: string; rolePrompt?: string }) {
    return generateSeatDuty(this.dataDir, input);
  }

  async summary(workshopId: string) {
    const workshop = await this.require(workshopId);
    const [seats, rooms, bulletin] = await Promise.all([
      Promise.all(workshop.seatIds.map(id => loadSeat(this.dataDir, workshopId, id))),
      Promise.all(workshop.roomIds.map(id => loadRoom(this.dataDir, workshopId, id))),
      readBulletin(this.dataDir, workshopId),
    ]);
    return {
      id: workshop.id, title: workshop.title, chairAgentId: workshop.chairAgentId,
      seats: seats.filter(Boolean).map(seat => ({ id: seat!.id, agentId: seat!.agentId,
        title: seat!.title, duty: seat!.duty, pending: !!seat!.pending,
        preview: conversationPreview(seat!.messages) })),
      rooms: rooms.filter(Boolean).map(room => ({ id: room!.id, title: room!.title,
        preview: conversationPreview(room!.publicMessages) })),
      bulletin,
    };
  }

  async bulletin(workshopId: string) {
    await this.require(workshopId);
    return readBulletin(this.dataDir, workshopId);
  }

  async bulletinHistory(workshopId: string) {
    await this.require(workshopId);
    return readBulletinHistory(this.dataDir, workshopId);
  }

  async mutateBulletin(workshopId: string, operations: BulletinOp[], source: SeatHistorySource = 'human') {
    await this.require(workshopId);
    const author = source === 'supervisor' ? '工作室主管' : source === 'human' ? '人类' : '系统';
    const attributed = source === 'supervisor'
      ? operations.map(op => op.op === 'remove' ? op : { ...op, author }) : operations;
    const bulletin = operations.length
      ? await applyBulletinOps(this.dataDir, workshopId, attributed, author)
      : await readBulletin(this.dataDir, workshopId);
    return { ...bulletin, changes: await readBulletinHistory(this.dataDir, workshopId) };
  }

  async revertBulletin(workshopId: string, sequence: number, source: SeatHistorySource = 'human') {
    await this.require(workshopId);
    const author = source === 'supervisor' ? '工作室主管' : source === 'human' ? '人类' : '系统';
    const bulletin = await revertBulletinChange(this.dataDir, workshopId, sequence, author);
    return { ...bulletin, changes: await readBulletinHistory(this.dataDir, workshopId) };
  }

  async saveOrganization(workshopId: string, input: unknown) {
    const organization = await saveWorkshopOrganization(this.dataDir, workshopId, input);
    this.changes?.publish(workshopId, 'workshop', workshopId);
    return organization;
  }

  organization(workshopId: string) {
    return loadWorkshopOrganization(this.dataDir, workshopId);
  }

  async openWorkspace(workshopId: string): Promise<string> {
    await this.require(workshopId);
    const workspacePath = workshopWorkspace(this.dataDir, workshopId);
    await fs.mkdir(workspacePath, { recursive: true });
    await openHostDirectory(workspacePath);
    return workspacePath;
  }
}

function workshopBusy() {
  return frameworkError({ code: 'CYCLONE_WORKSHOP_BUSY', kind: 'conflict',
    message: '工作室正在处理中或还有待处理派发', source: 'cyclone.workshops', retryable: false });
}

function workshopNotFound(workshopId: string) {
  return frameworkError({
    code: 'CYCLONE_WORKSHOP_NOT_FOUND', kind: 'not_found', message: '工作室不存在',
    source: 'cyclone.workshops', retryable: false, details: { workshopId },
  });
}
