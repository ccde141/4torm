/**
 * 归档管理器 —— meta.json 写入 + 执行结束标记 + 启动自愈
 *
 * 职责：
 * - start 时写 meta.json（executionId, workflowId, startTime, status: 'running'）
 * - end 时更新 meta.json（endTime, status: 'done' | 'error'）
 * - 启动自愈：扫描 data/tradewind/runs/ 下 status='running' 的遗留执行，标记为 'crashed'
 *
 * 写入失败向编排器报告；不得将内存终态冒充已提交的运行事实。
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { atomicWriteFile } from '../../shared/atomic-io.js';
import { FrameworkError } from '../../shared/framework-error.js';
import { loadHandoffRecovery } from './handoff-checkpoint.js';

export interface ExecutionMeta {
  executionId: string;
  workflowId: string;
  startTime: string;
  endTime?: string;
  status: 'running' | 'done' | 'error' | 'stopped' | 'crashed';
  mode?: 'manual' | 'auto';
  trigger?: { source: 'user' | 'conversation'; sessionId?: string; agentId?: string };
  errorCode?: string;
  errorMessage?: string;
}

type ArchiveIssueSink = (issue: { file: string; code: string }) => void;

export class ArchiveManager {
  private readonly runDir: string;
  private readonly metaPath: string;
  private meta: ExecutionMeta;
  /** 首个成功提交的终态锁定；失败不能阻止明确的后续持久化调用。 */
  private ended = false;
  private started = false;
  private endCommit: Promise<void> | null = null;

  constructor(runDir: string, executionId: string, workflowId: string, trigger?: ExecutionMeta['trigger'],
    mode?: ExecutionMeta['mode']) {
    this.runDir = runDir;
    this.metaPath = path.join(runDir, 'meta.json');
    this.meta = {
      executionId,
      workflowId,
      startTime: new Date().toISOString(),
      status: 'running',
      ...(mode ? { mode } : {}),
      ...(trigger ? { trigger } : {}),
    };
  }

  hasStarted(): boolean { return this.started; }

  /** 写入初始 meta.json，创建 runDir */
  async writeStart(): Promise<void> {
    try {
      await fs.mkdir(this.runDir, { recursive: true });
      await this.commitStart(this.meta);
    } catch (err) {
      throw this.writeError('start', err);
    }
  }

  async writeResume(crashed: ExecutionMeta): Promise<void> {
    if (this.started || crashed.status !== 'crashed' || crashed.executionId !== this.meta.executionId
      || crashed.workflowId !== this.meta.workflowId) {
      throw new FrameworkError({ code: 'TRADEWIND_RECOVERY_NOT_CRASHED', kind: 'conflict',
        message: '信风运行归档当前不允许接管', source: 'tradewind.archive', retryable: false });
    }
    const next: ExecutionMeta = { ...crashed, status: 'running' };
    delete next.endTime;
    delete next.errorCode;
    delete next.errorMessage;
    try { await this.commitStart(next); }
    catch (error) { throw this.writeError('start', error); }
  }

  private async commitStart(meta: ExecutionMeta): Promise<void> {
    await atomicWriteFile(this.metaPath, JSON.stringify(meta, null, 2));
    this.meta = meta;
    this.started = true;
  }

  /** 标记执行结束。'stopped' = 被外部 stop() 中止（未跑到 output 终点）。 */
  async writeEnd(status: 'done' | 'error' | 'stopped'): Promise<void> {
    const previous = this.endCommit ?? Promise.resolve();
    const current = previous.catch(() => {}).then(() => this.commitEnd(status));
    this.endCommit = current;
    try { await current; }
    finally { if (this.endCommit === current) this.endCommit = null; }
  }

  /** 条件交接收尾的事实提交失败可将已写终态降级，避免磁盘仍冒充正常完成。 */
  async recordFailure(error: FrameworkError): Promise<void> {
    const next: ExecutionMeta = { ...this.meta, status: 'error', endTime: new Date().toISOString(),
      errorCode: error.data.code, errorMessage: error.message };
    try { await atomicWriteFile(this.metaPath, JSON.stringify(next, null, 2)); }
    catch (cause) { throw this.writeError('end', cause); }
    this.meta = next;
    this.ended = true;
  }

  private async commitEnd(status: 'done' | 'error' | 'stopped'): Promise<void> {
    if (this.ended) return;
    const next = { ...this.meta, endTime: new Date().toISOString(), status };
    try {
      await atomicWriteFile(this.metaPath, JSON.stringify(next, null, 2));
    } catch (err) {
      throw this.writeError('end', err);
    }
    this.meta = next;
    this.ended = true;
  }

  private writeError(stage: 'start' | 'end', cause: unknown): FrameworkError {
    return new FrameworkError({
      code: 'TRADEWIND_ARCHIVE_WRITE_FAILED', kind: 'io',
      message: stage === 'start' ? '信风启动记录未能保存，工作流未开始执行'
        : '信风终态记录未能保存，请检查运行归档；不会自动重新执行工作流',
      source: 'tradewind.archive', retryable: false,
      details: { stage, executionId: this.meta.executionId, workflowId: this.meta.workflowId },
    }, { cause });
  }

  static async readMeta(runDir: string, identity: Pick<ExecutionMeta, 'workflowId' | 'executionId'>): Promise<ExecutionMeta> {
    const file = path.join(runDir, 'meta.json');
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size > 64 * 1024) throw invalidMeta();
    const meta = JSON.parse(await fs.readFile(file, 'utf8')) as ExecutionMeta | null;
    if (!meta || meta.workflowId !== identity.workflowId || meta.executionId !== identity.executionId
      || typeof meta.startTime !== 'string' || !Number.isFinite(Date.parse(meta.startTime))
      || !['running', 'crashed', 'done', 'error', 'stopped'].includes(meta.status)) throw invalidMeta();
    return meta;
  }

  /** 启动时补齐已交付归档，剩余遗留运行标为 crashed，保留原运行身份。 */
  static async healCrashed(runsRoot: string, onIssue?: ArchiveIssueSink): Promise<number> {
    let healed = 0;
    const root = await fs.lstat(runsRoot).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (!root) return 0;
    if (!root.isDirectory() || !(await fs.lstat(path.dirname(runsRoot))).isDirectory()) throw invalidMeta();
    const workflows = await fs.readdir(runsRoot, { withFileTypes: true });
    for (const workflow of workflows) {
      if (!workflow.isDirectory()) continue;
      const workflowDir = path.join(runsRoot, workflow.name);
      const executions = await fs.readdir(workflowDir, { withFileTypes: true }).catch(error => {
        reportIssue(onIssue, workflow.name, 'TRADEWIND_RECOVERY_ARCHIVE_INVALID', error);
        return [];
      });
      for (const execution of executions) {
        if (!execution.isDirectory()) continue;
        const folder = path.join(workflow.name, execution.name);
        const runDir = path.join(runsRoot, folder);
        try {
          const identity = { workflowId: workflow.name, executionId: execution.name };
          const meta = await ArchiveManager.readMeta(runDir, identity);
          if (meta.status !== 'running' && meta.status !== 'crashed') continue;
          const issue: ArchiveIssueSink = issue => onIssue?.({ ...issue, file: path.join(folder, issue.file) });
          if (await reconcileCompletedHandoff(runDir, meta, issue)) continue;
          if (meta.status !== 'running') continue;
          const crashed = { ...meta, status: 'crashed', endTime: new Date().toISOString() };
          await atomicWriteFile(path.join(runDir, 'meta.json'), JSON.stringify(crashed, null, 2));
          healed++;
        } catch (error) {
          reportIssue(onIssue, path.join(folder, 'meta.json'), 'TRADEWIND_RECOVERY_ARCHIVE_INVALID', error);
        }
      }
    }
    return healed;
  }
}

function invalidMeta(): FrameworkError {
  return new FrameworkError({ code: 'TRADEWIND_RECOVERY_ARCHIVE_INVALID', kind: 'io',
    message: '信风运行归档身份或状态无效', source: 'tradewind.archive', retryable: false });
}

function reportIssue(onIssue: ArchiveIssueSink | undefined, file: string, code: string, error?: unknown): void {
  onIssue?.({ file, code: error instanceof FrameworkError ? error.data.code : code });
}

async function reconcileCompletedHandoff(runDir: string, meta: ExecutionMeta, onIssue: ArchiveIssueSink): Promise<boolean> {
  const { checkpoint } = await loadHandoffRecovery(runDir, meta).catch(error => {
    reportIssue(onIssue, 'handoff-checkpoint.json', 'TRADEWIND_HANDOFF_CHECKPOINT_CORRUPT', error);
    return undefined;
  }) ?? {};
  if (checkpoint?.phase !== 'completed') return false;
  const file = path.join(runDir, 'output.json');
  const expected = [checkpoint.output];
  try {
    const stat = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (!stat) await atomicWriteFile(file, JSON.stringify(expected, null, 2));
    else if (!stat.isFile() || !isDeepStrictEqual(JSON.parse(await fs.readFile(file, 'utf8')), expected)) {
      reportIssue(onIssue, 'output.json', 'TRADEWIND_RECOVERY_OUTPUT_CONFLICT');
      return false;
    }
  } catch (error) {
    reportIssue(onIssue, 'output.json', 'TRADEWIND_RECOVERY_OUTPUT_INVALID', error);
    return false;
  }
  await atomicWriteFile(path.join(runDir, 'meta.json'), JSON.stringify({
    ...meta, status: 'done', endTime: checkpoint.output.timestamp,
  }, null, 2));
  return true;
}
