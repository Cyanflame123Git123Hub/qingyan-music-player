/**
 * 主进程路径授权（S-01）
 *
 * 用户显式授权过的音乐库根目录（通过"打开目录/文件"对话框选择）。
 * 持久化到 userData/allowed-roots.json，保证重启后已导入的音乐库仍可读取。
 * 相比原先放开整个用户主目录（会暴露 ~/.ssh 等敏感目录），改为按需动态授权。
 */

import { app } from 'electron'
import { promises as fsPromises, realpathSync } from 'fs'
import { join, normalize, resolve, relative, isAbsolute } from 'path'

const authorizedRoots = new Set<string>()

/**
 * 需要写入磁盘的授权根目录（用户显式选择的曲库）。
 *
 * 必须与 authorizedRoots 分开维护：持久化时若直接序列化 authorizedRoots，
 * 仅本次会话有效的授权会随下一次写盘一起落盘，从而绕过"不持久化"的意图。
 */
const persistentRoots = new Set<string>()

/** 根目录 realpath 缓存：根目录相对稳定，避免每次路径校验都触发磁盘查询 */
const rootRealpathCache = new Map<string, string>()

function getCoversRoot(): string {
  return normalize(join(app.getPath('userData'), 'covers'))
}

function getAllowedRootsFile(): string {
  return join(app.getPath('userData'), 'allowed-roots.json')
}

/**
 * 取路径的真实路径（解析符号链接）。
 * 路径不存在/无权限时退回纯词法 normalize，保证校验函数不抛异常。
 */
function realpathOrNormalize(p: string): string {
  try {
    return normalize(realpathSync.native(p))
  } catch {
    return normalize(p)
  }
}

/** 带缓存的根目录 realpath */
function rootRealpath(root: string): string {
  const cached = rootRealpathCache.get(root)
  if (cached !== undefined) return cached
  const value = realpathOrNormalize(root)
  rootRealpathCache.set(root, value)
  return value
}

/** 启动时载入已授权的根目录（文件不存在或损坏时视为无历史授权） */
export async function loadAuthorizedRoots(): Promise<void> {
  try {
    const raw = await fsPromises.readFile(getAllowedRootsFile(), 'utf-8')
    const list: unknown = JSON.parse(raw)
    if (Array.isArray(list)) {
      for (const p of list) {
        if (typeof p === 'string' && p) {
          const normalized = normalize(p)
          authorizedRoots.add(normalized)
          // 来自磁盘的条目本身就是持久授权，改写时不应丢失
          persistentRoots.add(normalized)
        }
      }
    }
  } catch {
    // 首次运行或文件损坏：忽略
  }
}

async function persistAuthorizedRoots(): Promise<void> {
  try {
    await fsPromises.writeFile(getAllowedRootsFile(), JSON.stringify([...persistentRoots]), 'utf-8')
  } catch {
    // 持久化失败不影响本次会话的授权
  }
}

/**
 * 将目录登记为授权根目录并持久化。
 * 仅用于用户在应用内显式选择曲库目录/文件的场景（重启后仍需读取）。
 */
export function authorizeDir(dirPath: string): void {
  authorize(dirPath, true)
}

/**
 * 仅本次会话有效的授权，不写入磁盘，重启后失效。
 *
 * 用于由操作系统转交过来的路径（文件关联、命令行参数）：用户的意图是
 * 「打开这个文件」，而不是「把这个目录永久授权给应用读取」。原实现与
 * 显式选择曲库走同一条持久化路径，于是双击一次音频文件就会把其所在目录
 * （可能是下载目录、桌面甚至系统目录）永久写进白名单。
 */
export function authorizeDirForSession(dirPath: string): void {
  authorize(dirPath, false)
}

function authorize(dirPath: string, persist: boolean): void {
  if (!dirPath || typeof dirPath !== 'string') return
  // 存真实路径，使其与后续 realpath 解析过的待校验路径处于同一形态
  const normalized = realpathOrNormalize(dirPath)
  authorizedRoots.add(normalized)
  if (!persist || persistentRoots.has(normalized)) return
  // 注意此处不能提前返回：同一目录可能先被会话级授权（文件关联），
  // 之后又被用户显式选为曲库，此时需要把它「提升」为持久授权
  persistentRoots.add(normalized)
  void persistAuthorizedRoots()
}

/**
 * 路径白名单校验：确保文件路径在允许的根目录内，防止渲染进程越权读取任意文件。
 * 允许的根目录 = 系统音乐目录 + 应用封面缓存目录 + 用户显式授权过的音乐库目录。
 *
 * S-09: 先对路径与根目录做 realpath 解析，避免"授权目录内的软链接指向外部"绕过白名单。
 */
export function isPathInAllowedRoot(filePath: string): boolean {
  if (!filePath || typeof filePath !== 'string') return false
  const resolved = realpathOrNormalize(resolve(filePath))
  const roots = [app.getPath('music'), getCoversRoot(), ...authorizedRoots].map(rootRealpath)
  for (const root of roots) {
    const rel = relative(root, resolved)
    // rel 不以 .. 开头且非绝对路径 => resolved 位于 root 之内（跨盘符时 relative 返回绝对路径）
    if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) return true
  }
  return false
}

/**
 * 获取当前可监控的目录根（用于 chokidar 文件监控）。
 *
 * 监控目标 = 系统音乐目录 + 用户持久授权的曲库目录（persistentRoots）。
 * 排除：会话级临时授权（authorizeDirForSession，重启失效）与封面缓存目录
 *（covers 目录由应用自身写入，监控会触发自我反馈）。
 *
 * 返回真实路径（已 realpath 解析），chokidar 监听与 isPathInAllowedRoot
 * 校验使用同一形态的路径，避免软链接绕过。
 */
export function getWatchableRoots(): string[] {
  const roots = new Set<string>([
    app.getPath('music'),
    ...persistentRoots,
  ])
  return [...roots].map(rootRealpath)
}
