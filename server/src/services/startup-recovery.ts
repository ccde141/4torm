import fs from 'node:fs/promises';
import path from 'node:path';
import { healAgentLocks } from '../engine/shared/agent-lock.js';
import { ArchiveManager } from '../engine/tradewind/orchestrator/archive-manager.js';
import { tradewindRunsDir } from './data-paths.js';
import { recoverCycloneDispatches } from '../engine/cyclone/dispatch-queue.js';
import { frameworkErrorFromUnknown } from '../engine/shared/framework-error.js';

export interface StartupRecoveryResult {
  releasedAgents: string[];
  crashedRuns: number;
  removedTempFiles: number;
  failedCycloneDispatches: number;
  crashedTideRuns: number;
}

interface StartupRecoveryIssue {
  scope: string;
  code: string;
  file?: string;
  taskId?: string;
}

/** Reports scoped startup failures without returning stored filenames through public health. */
export class StartupRecoveryDiagnostics {
  private readonly entries = new Map<string, { failed: boolean; count: number; codes: Set<string> }>();

  constructor(private readonly report?: (issue: StartupRecoveryIssue) => void) {}

  async run<T>(scope: string, operation: () => T | Promise<T>): Promise<T | undefined> {
    try { return await operation(); }
    catch (error) {
      const failure = frameworkErrorFromUnknown(error, `startup.${scope}`);
      const errno = (error as NodeJS.ErrnoException | null | undefined)?.code;
      const code = failure.code === 'INTERNAL_ERROR' && typeof errno === 'string' && /^E[A-Z0-9_]+$/.test(errno)
        ? errno : failure.code === 'INTERNAL_ERROR' ? 'STARTUP_RECOVERY_FAILED' : failure.code;
      this.record(scope, { code }, true);
      return undefined;
    }
  }

  recordIssues(scope: string, issues: readonly Omit<StartupRecoveryIssue, 'scope'>[]): void {
    for (const issue of issues) this.record(scope, issue, false);
  }

  failed(scope: string): boolean { return this.entries.get(scope)?.failed === true; }

  health() {
    const recovery = [...this.entries].sort(([left], [right]) => left.localeCompare(right)).map(([scope, value]) => ({
      scope, status: value.failed ? 'unavailable' as const : 'partial' as const,
      count: value.count, codes: [...value.codes].sort(),
    }));
    return { status: recovery.length ? 'degraded' as const : 'ok' as const, ...(recovery.length ? { recovery } : {}) };
  }

  private record(scope: string, issue: Omit<StartupRecoveryIssue, 'scope'>, failed: boolean): void {
    const current = this.entries.get(scope) ?? { failed: false, count: 0, codes: new Set<string>() };
    current.failed ||= failed;
    current.count++;
    current.codes.add(issue.code);
    this.entries.set(scope, current);
    this.report?.({ scope, ...issue });
  }
}

const CONTROL_DIRS = ['agents', 'convection', 'tide', 'cyclone', 'tradewind', 'mcp', 'tools'];
const SKIPPED_DIRS = new Set(['workspace', '.workspace', 'executors']);
const ATOMIC_TEMP = /\.(\d+)\.[0-9a-f-]{36}\.tmp$/i;
const STORAGE_TEMP = /\.(\d+)\.\d+\.[a-z0-9]{6}\.tmp$/i;
const LEGACY_TASKBOARD_TEMP = /\.taskboard\.json\.tmp$/i;

function isFrameworkTempFile(name: string): boolean {
  const match = ATOMIC_TEMP.exec(name) ?? STORAGE_TEMP.exec(name);
  return match ? Number(match[1]) !== process.pid : LEGACY_TASKBOARD_TEMP.test(name);
}

async function readEntries(dir: string): Promise<import('node:fs').Dirent[]> {
  try {
    return await fs.readdir(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

async function removeTempsInDir(dir: string): Promise<number> {
  let removed = 0;
  for (const entry of await readEntries(dir)) {
    const target = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name.toLowerCase())) removed += await removeTempsInDir(target);
    } else if (entry.isFile() && isFrameworkTempFile(entry.name)) {
      await fs.rm(target, { force: true });
      removed++;
    }
  }
  return removed;
}

export async function cleanupFrameworkTempFiles(dataDir: string): Promise<number> {
  let removed = 0;
  for (const entry of await readEntries(dataDir)) {
    if (entry.isFile() && isFrameworkTempFile(entry.name)) {
      await fs.rm(path.join(dataDir, entry.name), { force: true });
      removed++;
    }
  }
  for (const dir of CONTROL_DIRS) removed += await removeTempsInDir(path.join(dataDir, dir));
  return removed;
}

interface TideStartupRecovery {
  recoverDeletions(): Promise<readonly Omit<StartupRecoveryIssue, 'scope'>[]>;
  recoverRuns(): Promise<number>;
}

export async function recoverStartupState(dataDir: string, tide: TideStartupRecovery,
  diagnostics?: StartupRecoveryDiagnostics,
): Promise<StartupRecoveryResult> {
  const run = <T>(scope: string, work: () => Promise<T>) => diagnostics ? diagnostics.run(scope, work) : work();
  const removedTempFiles = await run('cleanup', () => cleanupFrameworkTempFiles(dataDir));
  await run('tide-task-deletions', async () => {
    const issues = await tide.recoverDeletions();
    diagnostics?.recordIssues('tide-task-deletions', issues);
  });
  const [releasedAgents, crashedRuns, failedCycloneDispatches,
    crashedTideRuns] = await Promise.all([
    run('agent-locks', () => healAgentLocks(dataDir)),
    run('tradewind-runs', () => ArchiveManager.healCrashed(tradewindRunsDir(dataDir), diagnostics
      ? issue => diagnostics.recordIssues('tradewind-runs', [issue]) : undefined)),
    run('cyclone-dispatches', () => recoverCycloneDispatches(dataDir)),
    run('tide-runs', () => tide.recoverRuns()),
  ]);
  return { releasedAgents: releasedAgents ?? [], crashedRuns: crashedRuns ?? 0, removedTempFiles: removedTempFiles ?? 0,
    failedCycloneDispatches: failedCycloneDispatches ?? 0, crashedTideRuns: crashedTideRuns ?? 0 };
}
