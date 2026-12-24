/**
 * 音频格式单一真源（主进程与渲染层共用）
 *
 * 背景：扩展名白名单曾散落 6 份副本（扫描入库 / 文件监听 / 双击打开 / 歌词推断 /
 * 封面推断 / MIME），加一种格式要逐处补，漏一处就会出现「扫得到却播不了」
 * 「有同名歌词却关联不上」「双击无反应」这类只影响部分链路的怪现象。
 * 现在所有链路都从这里派生：
 * - 扫描入库：main/scanAudio
 * - 文件监听：main/fs-watcher
 * - 双击 / 命令行打开：main/open-files
 * - 同名歌词 / 封面推断：renderer/utils/inferLyricPath、inferCoverPath
 * - 播放 MIME：renderer/services/AudioService、main/media-protocol
 * - Windows 文件关联：package.json 的 build.win.fileAssociations
 *   （不能在 JSON 里 import，改由单测断言两侧一致）
 *
 * 判定只做纯字符串处理，不依赖 node:path，渲染层可直接引用。
 */

/**
 * 音频扩展名白名单（含点，小写）。
 * 顺序即「同名歌词 / 同名封面」候选的探测优先级：越靠前的容器越常见。
 */
export const AUDIO_EXTS: readonly string[] = [
  '.mp3', '.flac', '.wav', '.ogg', '.m4a', '.aac', '.wma', '.opus',
  '.ape', '.dsf', '.dff', '.aiff', '.alac', '.mka',
]

const AUDIO_EXT_SET: ReadonlySet<string> = new Set(AUDIO_EXTS)

/**
 * 白名单的只读集合形式：高频判定（扫描 / 监听）直接 has()，
 * 调用方复用同一实例，不再各自 new Set 出一份副本。
 */
export { AUDIO_EXT_SET }

/**
 * 标签通常位于文件尾部的格式：APE（APEv2）/ AIFF / DSD（ID3v2 在尾部）/ Matroska。
 * 这些格式只读 16KB 文件头往往拿不到标签，扫描时需回退读一段尾部。
 */
export const TAIL_TAG_EXTS: readonly string[] = ['.ape', '.aiff', '.dsf', '.dff', '.mka']

/** 该文件是否属于「标签通常在尾部」的格式 */
export function prefersTailTags(filePath: string): boolean {
  return TAIL_TAG_EXTS.includes(extensionOf(filePath))
}

/**
 * 取路径的小写扩展名（含点）；无扩展名或纯文件名返回空串。
 * 与 path.extname 语义一致，但不引入 node 模块（渲染层同样可用）。
 */
export function extensionOf(filePath: string): string {
  if (typeof filePath !== 'string' || filePath === '') return ''
  const slash = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'))
  const dot = filePath.lastIndexOf('.')
  if (dot <= slash) return ''
  return filePath.slice(dot).toLowerCase()
}

/** 是否白名单内的音频文件（判断依据只有扩展名，不做存在性检查） */
export function isAudioFile(filePath: string): boolean {
  return AUDIO_EXT_SET.has(extensionOf(filePath))
}

/**
 * CUE 分轨索引（.cue 只是曲目表，不含音频流）。
 * 系统会把它和音频一起转交过来，但入库 / 播放都不成立，只做识别与提示。
 */
export const CUE_EXTS: readonly string[] = ['.cue']

/** 是否为 CUE 分轨索引文件 */
export function isCueFile(filePath: string): boolean {
  return CUE_EXTS.includes(extensionOf(filePath))
}

/** .cue 被双击 / 通过命令行打开时的提示：说明为什么没有被播放 */
export const CUE_UNSUPPORTED_HINT =
  'CUE 分轨暂不支持：请先按 .cue 拆成单曲音频文件后再导入'

/**
 * 扩展名 → MIME。
 * <audio> 与实际 HTTP 响应都靠它识别容器；DSD（.dsf/.dff）与 APE 没有注册 MIME，
 * 沿用业界通行的 x- 形式，Chromium 仍按扩展名与嗅探结果解码。
 */
export const AUDIO_MIME: Readonly<Record<string, string>> = {
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.alac': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wma': 'audio/x-ms-wma',
  '.ape': 'audio/x-ape',
  '.dsf': 'audio/x-dsf',
  '.dff': 'audio/x-dff',
  '.aiff': 'audio/aiff',
  '.mka': 'audio/x-matroska',
}

/** 取音频 MIME；非白名单格式或表内缺失时回退 octet-stream */
export function audioMimeOf(filePath: string): string {
  return AUDIO_MIME[extensionOf(filePath)] ?? 'application/octet-stream'
}
