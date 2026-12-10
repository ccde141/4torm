/**
 * 文件工具共享路径解析 + 控制面写保护
 *
 * 两档文件访问语义：
 *   - 相对路径统一基于 ctx.workspaceDir
 *   - project 仅允许项目目录和当前工作区
 *   - unrestricted 允许其他绝对路径
 *
 * 使用方式：
 *   import { resolvePath } from './_resolve.js'
 *   const resolved = resolvePath(args.filePath, ctx)
 */
import { lstatSync, readlinkSync, realpathSync } from 'node:fs'
import path from 'node:path'

// 框架控制面文件/目录（相对 dataDir）：即便 unrestricted 也禁止 agent 直接写，
// 否则可绕过 create_automation / create_workflow 的专用工具与人工确认，伪造任务/工作流/注册表。
const CONTROL_PLANE_FILES = ['tide/tasks.json', 'agents/registry.json', 'tools/registry.json']
const CREDENTIAL_FILES = ['providers.json', 'mcp/servers.json']
// 工作流目录：保护每个工作流的控制文件（graph.json / meta.json 等），
// 但**放行** {wfId}/workspace/ —— 那是 agent 的工作区，本就该自由读写（信封产物、交付物等）。
const WORKFLOWS_ROOT = 'tradewind/workflows'
const TOOL_EXECUTORS_ROOT = 'tools/executors'
const SKILLS_ROOT = 'skills'
const DELEGATION_ROOTS = ['delegation', 'runtime/delegations', 'collaboration/receipts']

/** target 是否等于 base 或落在 base 目录内（用 path.relative 归一化分隔符/盘符/大小写，跨平台稳） */
function within(target, base) {
  const rel = path.relative(base, target)
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
}

function canonicalPath(target, depth = 0) {
  if (depth > 20) throw new Error(`符号链接层级过深：${target}`)
  const absolute = path.resolve(target)
  try {
    return path.resolve(realpathSync.native(absolute))
  } catch { /* 路径末尾尚不存在或含悬空链接时逐段解析 */ }
  const root = path.parse(absolute).root
  const parts = absolute.slice(root.length).split(path.sep).filter(Boolean)
  let cursor = root
  let missing = false
  for (const part of parts) {
    if (missing) {
      cursor = path.join(cursor, part)
      continue
    }
    const candidate = path.join(cursor, part)
    let stat
    try {
      stat = lstatSync(candidate)
    } catch {
      try {
        cursor = realpathSync.native(cursor)
      } catch { /* 保留已有前缀 */ }
      cursor = path.join(cursor, part)
      missing = true
      continue
    }
    if (!stat.isSymbolicLink()) {
      cursor = candidate
      continue
    }
    try {
      cursor = realpathSync.native(candidate)
    } catch {
      const link = readlinkSync(candidate)
      cursor = canonicalPath(path.resolve(path.dirname(candidate), link), depth + 1)
    }
  }
  return path.resolve(cursor)
}

function normalizeLevel(level) {
  return level === 'unrestricted' ? 'unrestricted' : 'project'
}

function assertInAllowedRoot(resolved, target, ctx) {
  if (normalizeLevel(ctx.sandboxLevel) === 'unrestricted') return
  const roots = [ctx.projectDir, ctx.workspaceDir].filter(Boolean).map(canonicalPath)
  if (!roots.some(root => within(target, root))) {
    throw new Error(`项目级权限仅允许访问当前工作区或项目目录：${resolved}`)
  }
}

function assertDelegationPathAccess(resolved, target, ctx, opts) {
  if (!ctx.dataDir) return
  const roots = DELEGATION_ROOTS.map(part => path.resolve(ctx.dataDir, part))
  const replacesSubtree = opts.write || opts.delete
  const denied = (candidate, root) => within(windowsPath(candidate), windowsPath(root))
    || (replacesSubtree && within(windowsPath(root), windowsPath(candidate)))
  if (roots.some(root => denied(resolved, root) || denied(target, canonicalPath(root)))) {
    throw new Error(`拒绝访问受保护的委托控制目录：${resolved}。请通过框架委托接口访问。`)
  }
}

function windowsPath(target) {
  if (process.platform !== 'win32') return target
  const root = path.parse(target).root
  return root + target.slice(root.length).split(path.sep)
    .map(part => part.split(':', 1)[0].replace(/[ .]+$/, '')).join(path.sep)
}

function assertCredentialPathAccess(resolved, target, ctx, opts) {
  if (!ctx.dataDir) return
  const denied = (candidate, file) => {
    candidate = windowsPath(candidate)
    file = windowsPath(file)
    if (within(candidate, file) || ((opts.write || opts.delete) && within(file, candidate))) return true
    // Atomic replacement files temporarily contain the same configuration.
    if (path.relative(path.dirname(file), path.dirname(candidate)) !== '') return false
    const basename = value => process.platform === 'win32' ? path.basename(value).toLowerCase() : path.basename(value)
    const name = basename(candidate)
    return name.startsWith(`${basename(file)}.`) && name.endsWith('.tmp')
  }
  for (const part of CREDENTIAL_FILES) {
    const file = path.resolve(ctx.dataDir, part)
    // The configured file itself may be a symbolic link. Its replacement files
    // still live alongside the configured entry, under the real parent directory.
    const storedFile = path.join(canonicalPath(path.dirname(file)), path.basename(file))
    if (denied(resolved, file) || denied(target, storedFile) || denied(target, canonicalPath(storedFile))) {
      throw new Error(`拒绝访问受保护的框架配置：${resolved}。请通过框架设置管理。`)
    }
  }
}

// 写入与删除使用同一组控制面声明；删除额外保护这些位置的祖先。
function controlPlanePaths(ctx, resolve = canonicalPath) {
  const relative = part => resolve(path.resolve(ctx.dataDir, part))
  return {
    files: CONTROL_PLANE_FILES.map(relative),
    workflowRoot: relative(WORKFLOWS_ROOT),
    executorRoot: relative(TOOL_EXECUTORS_ROOT),
    skillRoot: relative(SKILLS_ROOT),
  }
}

function isWorkflowControl(target, root) {
  if (!within(target, root)) return false
  const parts = path.relative(root, target).split(path.sep)
  return !(parts.length >= 2 && parts[1] === 'workspace')
}

function isExecutorLocation(target, locations) {
  if (within(target, locations.executorRoot)) return true
  if (!within(target, locations.skillRoot)) return false
  const parts = path.relative(locations.skillRoot, target).split(path.sep)
  return parts.length >= 2 && parts[1] === 'executors'
}

/** 写操作前校验：命中可读控制面则拒绝。 */
function assertWritable(resolved, ctx) {
  if (!ctx.dataDir) return
  const requestedTarget = path.resolve(resolved)
  const target = canonicalPath(resolved)
  const locations = controlPlanePaths(ctx)
  const requestedLocations = controlPlanePaths(ctx, part => path.resolve(part))
  const fileHit = locations.files.some(file => path.relative(file, target) === '')
  const workflowHit = isWorkflowControl(target, locations.workflowRoot)
  const inExecutorDirectory = isExecutorLocation(target, locations)
    || isExecutorLocation(requestedTarget, requestedLocations)
  let existingExecutorHit = false
  if (inExecutorDirectory) {
    try {
      existingExecutorHit = lstatSync(target).isFile()
    } catch { /* 尚未存在的执行器草稿允许创建 */ }
  }

  if (existingExecutorHit) {
    throw new Error(`拒绝改写已有工具执行器：${resolved}。请创建新的执行器草稿并走工具注册确认，已有执行器只能由人类在框架外维护。`)
  }

  if (fileHit || workflowHit) {
    throw new Error(`拒绝写入框架控制文件：${resolved}。潮汐任务/工作流/注册表须经专用工具 + 人工确认，不能直接改写。`)
  }
}

/** rm 不能经父目录删掉控制面；同时检查实际目标与配置入口，防止链接绕过。 */
function assertDeletable(resolved, ctx) {
  if (!ctx.dataDir) return
  for (const resolve of [part => path.resolve(part), canonicalPath]) {
    const target = resolve(resolved)
    const locations = controlPlanePaths(ctx, resolve)
    const ancestorHit = locations.files.some(file => within(file, target))
      || within(locations.workflowRoot, target)
      || within(locations.executorRoot, target)
      || within(locations.skillRoot, target)
    // 单个技能的目录也包含注册与执行器资源，须经技能管理入口删除。
    const skillOwnerHit = within(target, locations.skillRoot)
      && path.relative(locations.skillRoot, target).split(path.sep).length <= 1
    if (ancestorHit || skillOwnerHit || isWorkflowControl(target, locations.workflowRoot)
      || isExecutorLocation(target, locations)) {
      throw new Error(`拒绝删除受保护目录或其父目录：${resolved}。框架控制文件、工具和技能须经对应管理入口维护。`)
    }
  }
}

/**
 * @param {string} fp 用户传入的文件路径（相对或绝对）
 * @param {{ dataDir?: string, workspaceDir: string, projectDir: string, sandboxLevel?: 'project' | 'unrestricted' | 'strict' | 'relaxed' }} ctx
 * @param {{ write?: boolean, delete?: boolean }} [opts] 删除包含写保护与祖先保护；普通写入保持原语义。
 * @returns {string} 校验通过后的绝对路径
 */
export function resolvePath(fp, ctx, opts = {}) {
  if (!fp) throw new Error('缺少 filePath 参数')
  const resolved = path.isAbsolute(fp) ? path.resolve(fp) : path.resolve(ctx.workspaceDir, fp)

  const target = ctx.dataDir || normalizeLevel(ctx.sandboxLevel) !== 'unrestricted'
    ? canonicalPath(resolved) : resolved
  assertInAllowedRoot(resolved, target, ctx)
  assertDelegationPathAccess(resolved, target, ctx, opts)
  assertCredentialPathAccess(resolved, target, ctx, opts)
  if (opts.write || opts.delete) assertWritable(resolved, ctx)
  if (opts.delete) assertDeletable(resolved, ctx)
  return resolved
}
