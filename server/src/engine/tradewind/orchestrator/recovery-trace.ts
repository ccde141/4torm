import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteFile } from '../../shared/atomic-io.js';
import { frameworkError, FrameworkError } from '../../shared/framework-error.js';

const maxTailBytes = 256 * 1024;

/** 有效检查点允许从同一归档继续。先保全中断写入的尾部，再恢复 JSONL 写入边界。 */
export async function prepareHandoffRecoveryTrace(runDir: string): Promise<void> {
  const file = path.join(runDir, 'events.jsonl');
  try {
    const stat = await fileStat(file);
    if (!stat) return;
    const handle = await fs.open(file, 'r+');
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size !== stat.size) {
        throw traceError('TRADEWIND_RECOVERY_TRACE_INVALID', '信风事件归档在接管期间变化');
      }
      if (!stat.size) return;
      const buffer = Buffer.alloc(Math.min(stat.size, maxTailBytes));
      const start = stat.size - buffer.length;
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
      if (bytesRead !== buffer.length) throw traceError('TRADEWIND_RECOVERY_TRACE_INVALID', '信风事件归档未能完整核验');
      const newline = buffer.lastIndexOf(10);
      if (newline === buffer.length - 1) return;
      if (newline < 0 && start > 0) throw traceError(
        'TRADEWIND_RECOVERY_TRACE_TAIL_TOO_LARGE', '信风事件归档尾部超过自动修复上限');
      const raw = buffer.subarray(newline + 1);
      if (completeEvent(raw)) {
        await handle.write('\n', stat.size, 'utf8');
      } else {
        const offset = start + newline + 1;
        await preserveTail(runDir, offset, raw);
        await handle.truncate(offset);
      }
      await handle.sync();
    } finally { await handle.close(); }
  } catch (error) {
    if (error instanceof FrameworkError) throw error;
    throw traceError('TRADEWIND_RECOVERY_TRACE_INVALID', '信风事件归档无法接管', error);
  }
}

async function fileStat(file: string) {
  const stat = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (stat && !stat.isFile()) throw traceError('TRADEWIND_RECOVERY_TRACE_INVALID', '信风事件归档文件类型无效');
  return stat;
}

function completeEvent(raw: Buffer): boolean {
  try {
    const event = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
    return !!event && typeof event.eventTypeId === 'string' && typeof event.nodeId === 'string'
      && typeof event.timestamp === 'string' && Number.isFinite(Date.parse(event.timestamp));
  } catch { return false; }
}

async function preserveTail(runDir: string, offset: number, raw: Buffer): Promise<void> {
  const hash = createHash('sha256').update(raw).digest('hex');
  const file = path.join(runDir, `events.partial-${offset}-${hash}.json`);
  const saved = JSON.stringify({ byteOffset: offset, encoding: 'base64', bytes: raw.toString('base64') });
  const stat = await fileStat(file);
  if (!stat) await atomicWriteFile(file, saved);
  else if (stat.size !== Buffer.byteLength(saved) || await fs.readFile(file, 'utf8') !== saved) {
    throw traceError('TRADEWIND_RECOVERY_TRACE_CONFLICT', '信风事件尾部备份存在冲突，已保留原文件');
  }
}

function traceError(code: string, message: string, cause?: unknown): FrameworkError {
  return frameworkError({ code, kind: 'io', message, source: 'tradewind.archive', retryable: false }, { cause });
}
