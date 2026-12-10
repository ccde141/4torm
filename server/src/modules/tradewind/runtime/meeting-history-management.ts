import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { atomicWriteFile } from '../../../engine/shared/atomic-io.js';
import { getMeetingFileName, getMeetingsDir } from '../../../engine/tradewind/foundation/archive-paths.js';
import type { ActiveMeeting } from '../../../engine/tradewind/nodes/meeting.js';
import { publishMeetingCompaction } from '../../../engine/tradewind/execution/meeting-compaction-progress.js';
import type { CompactionProgress } from '../../../engine/shared/compaction/index.js';
import { meetingDisplaySnapshot } from '../../../engine/tradewind/execution/meeting-display.js';

/** Archive first, commit cleared records second, then expose the cleared live state. */
export async function resetMeetingHistory(nodeId: string, meeting: ActiveMeeting,
  scope: 'public' | 'chair' | 'both' = 'both', signal = meeting.roundAbort?.signal ?? meeting.signal) {
  const progress: CompactionProgress = { type: 'compact-start', id: randomUUID(), operation: 'reset',
    reason: 'manual', startedAt: Date.now(), updatedAt: Date.now() };
  const { session } = meeting;
  const target = scope === 'chair' ? 'chair' : 'public';
  const resetPublic = scope !== 'chair';
  const resetChair = scope !== 'public';
  const messagesBefore = (resetPublic ? session.publicMessages.length : 0) + (resetChair ? session.chairMessages.length : 0);
  const snapshot = meetingDisplaySnapshot(session);
  const archiveId = `${Date.now()}-${randomUUID()}-reset.json`;
  publishMeetingCompaction(session, target, progress);
  try {
    signal.throwIfAborted();
    await fs.mkdir(meeting.compactArchiveDir, { recursive: true });
    await atomicWriteFile(path.join(meeting.compactArchiveDir, archiveId), JSON.stringify({
      scope, round: session.round,
      ...(resetPublic && { publicMessages: snapshot.publicMessages, activePublicMessages: session.publicMessages }),
      ...(resetChair && { chairMessages: snapshot.chairMessages, chairActiveContext: session.chairActiveContext,
        chairContextRawCount: session.chairContextRawCount, chairContextPublicAnchor: session.chairContextPublicAnchor }),
    }), signal);
    signal.throwIfAborted();
    await session.usageRecorder.clearPromptMeasurement();
    if (meeting.runDir) {
      const directory = getMeetingsDir(meeting.runDir);
      await fs.mkdir(directory, { recursive: true });
      const commit = () => atomicWriteFile(path.join(directory, getMeetingFileName(nodeId, session.round)), JSON.stringify({
        publicMessages: resetPublic ? [] : snapshot.publicMessages,
        activePublicMessages: resetPublic ? [] : session.publicMessages,
        chairMessages: resetChair ? [] : snapshot.chairMessages,
      }), signal);
      if (resetChair) await clearChairSnapshot(meeting.runDir, nodeId, commit, signal);
      else await commit();
    }
    if (resetPublic) {
      session.publicMessages = [];
      delete session.publicDisplayHistory;
      delete session.publicDisplayContextCount;
    }
    if (resetChair) {
      session.chairMessages = [];
      delete session.chairActiveContext;
      delete session.chairContextRawCount;
      delete session.chairContextPublicAnchor;
    }
    publishMeetingCompaction(session, target, { ...progress, type: 'compact-done', updatedAt: Date.now() });
    return { archiveId, messagesBefore, messagesAfter: 0, summaryUpdated: false };
  } catch (error) {
    if (session.compactions?.[target]?.type === 'compact-start') {
      publishMeetingCompaction(session, target, { ...progress, type: 'compact-failed',
        updatedAt: Date.now(), aborted: signal.aborted, message: error instanceof Error ? error.message : String(error) });
    }
    throw error;
  }
}

/** Roll the chair sidecar back if publishing the canonical round snapshot fails. */
async function clearChairSnapshot(runDir: string, nodeId: string, publishRound: () => Promise<void>, signal: AbortSignal) {
  const file = path.join(runDir, `chair-context-${nodeId}.json`);
  const previous = await fs.readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  await atomicWriteFile(file, '[]', signal);
  try { await publishRound(); }
  catch (error) {
    try {
      if (previous === undefined) await fs.rm(file, { force: true });
      else await atomicWriteFile(file, previous);
    } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], '会长上下文回滚失败，原文已保存在归档', { cause: rollbackError });
    }
    throw error;
  }
}
