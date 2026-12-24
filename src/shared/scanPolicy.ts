/**
 * 扫描策略（主进程与渲染层共用）
 *
 * 两个目标：
 * 1) 只把音频文件纳入曲库：扩展名白名单是唯一入口（其余格式一律不进扫描结果）；
 * 2) 目录过滤：系统 / 程序 / 回收站等目录既不遍历，也不允许被添加成音乐库根
 *    （误加整个磁盘或 C:\Windows 会带来巨量无意义遍历与越权读取风险）。
 *
 * 这里只做纯路径判定（不触碰文件系统），存在性 / 是否目录 / 是否可读由主进程叠加。
 */

/** 音频扩展名白名单（与 scanAudio / fs-watcher / 渲染层入库保持一致） */
export const AUDIO_FILE_EXTS: readonly string[] = [
  '.mp3', '.flac', '.wav', '.ogg', '.m4a', '.aac', '.wma', '.opus',
]

/**
 * 遍历时直接跳过的目录名（小写比较）。
 * 只收录「永远不会是用户音乐库」的系统 / 程序 / 版本控制 / 依赖目录，
 * 避免误伤用户自定义的普通音乐文件夹。
 */
const EXCLUDED_DIR_NAMES: ReadonlySet<string> = new Set([
  // Windows 系统与卷信息
  'windows', 'winsxs', 'system32', 'syswow64', 'driverstore', 'drivers',
  '$windows.~bt', '$windows.~ws', '$recycle.bin', 'recycler',
  'system volume information', 'recovery', 'perflogs', 'msocache', 'config.msi',
  'documents and settings', 'program files', 'program files (x86)', 'programdata',
  // 用户配置 / 应用数据（含缓存与数据库）
  'appdata', 'application data', 'local settings',
  // 常见聊天 / 语音软件目录：里面的音频是语音消息、接收文件，不是音乐
  'wechat files', 'xwechat_files', 'wechat', 'weixin', 'wxwork', 'wework',
  'tencent files', 'tencent', 'qq', 'qqnt', 'nt_qq',
  'dingtalk', 'feishu', 'lark', 'slack', 'discord',
  'telegram desktop', 'telegram', 'whatsapp', 'signal', 'skype', 'messenger',
  'aliwangwang',
  // 开发 / 依赖 / 版本控制 / 测试夹具（E2E 临时音频目录，避免被扫描进真实曲库）
  'node_modules', '.git', '.svn', '.hg', 'venv', '__pycache__', '.e2e-music', '.e2e-music-short',
])

/**
 * 音乐软件目录名（放行名单）：这些目录本身是用户音乐库的一部分，
 * 即使与上面的排除规则同名也一律按音乐目录对待（例如 QQ 与 QQMusic）。
 */
const MUSIC_APP_DIR_NAMES: ReadonlySet<string> = new Set([
  'qqmusic', 'qq音乐', 'cloudmusic', '网易云音乐', 'netease cloud music',
  'kugou', 'kgmusic', '酷狗音乐', 'kuwo', 'kwmusic', '酷我音乐',
  'spotify', 'itunes', 'apple music', 'foobar2000', 'aimp', 'musicbee',
  'migu', '咪咕音乐', 'music library', 'musiclibrary',
])

/** 目录名是否属于「永不扫描」的系统 / 程序目录（音乐软件目录优先放行） */
export function isExcludedDirName(name: string): boolean {
  const key = name.trim().toLowerCase()
  if (MUSIC_APP_DIR_NAMES.has(key)) return false
  return EXCLUDED_DIR_NAMES.has(key)
}

/** 目录名是否属于已知音乐软件目录（放行名单） */
export function isMusicAppDirName(name: string): boolean {
  return MUSIC_APP_DIR_NAMES.has(name.trim().toLowerCase())
}

/** 目录可添加性判定结果 */
export type MusicRootCheck =
  | { ok: true }
  | { ok: false; reason: string }

/**
 * 纯路径策略判定：什么样的目录不能作为音乐库根。
 * 返回 ok=false 时 reason 可直接展示给用户。
 */
export function checkMusicRootPath(dirPath: string): MusicRootCheck {
  if (typeof dirPath !== 'string' || dirPath.trim() === '') {
    return { ok: false, reason: '未选择文件夹' }
  }
  const normalized = dirPath.replace(/\\/g, '/').trim()

  // 绝对路径：Windows 盘符 / POSIX 根
  const isAbsolute = /^([a-zA-Z]:\/|\/)/.test(normalized)
  if (!isAbsolute) {
    return { ok: false, reason: '请选择绝对路径的文件夹' }
  }

  // 整个磁盘（C:\ / D:/ 或 /）不能作为音乐库：遍历代价极大且几乎全是系统文件
  if (/^[a-zA-Z]:\/?$/.test(normalized) || normalized === '/') {
    return { ok: false, reason: '不能添加整个磁盘，请选择具体的音乐文件夹' }
  }

  const segments = normalized.split('/').filter(Boolean)
  for (const segment of segments) {
    if (isExcludedDirName(segment)) {
      return { ok: false, reason: `“${segment}”属于系统或程序目录，不能作为音乐库` }
    }
  }

  return { ok: true }
}
