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
  // 第二批扩容（mpv 内置 ffmpeg 均可解码）：有声音频 / 无损 / 环绕声容器
  '.m4b', '.aif', '.aifc', '.oga', '.wv', '.tak', '.tta', '.mpc', '.caf', '.ac3', '.dts',
]

const AUDIO_EXT_SET: ReadonlySet<string> = new Set(AUDIO_EXTS)

/**
 * 白名单的只读集合形式：高频判定（扫描 / 监听）直接 has()，
 * 调用方复用同一实例，不再各自 new Set 出一份副本。
 */
export { AUDIO_EXT_SET }

/**
 * 标签通常位于文件尾部的格式：APE（APEv2）/ AIFF 家族（ID3 chunk 常挂在音频块后）/
 * DSD（ID3v2 在尾部）/ Matroska（Tags 在 Segment 尾部）/
 * WavPack、Musepack、TAK（均使用 APEv2 尾部标签）。
 * 这些格式只读 16KB 文件头往往拿不到标签，扫描时需回退读一段尾部。
 */
export const TAIL_TAG_EXTS: readonly string[] = [
  '.ape', '.aiff', '.aif', '.aifc', '.dsf', '.dff', '.mka', '.wv', '.mpc', '.tak',
]

/** 该文件是否属于「标签通常在尾部」的格式 */
export function prefersTailTags(filePath: string): boolean {
  return TAIL_TAG_EXTS.includes(extensionOf(filePath))
}

/**
 * 头部解析不到标签时，是否值得回退读一段文件尾：
 * 除 TAIL_TAG_EXTS 外，还包含 moov 后置（非 faststart）的 MP4 家族（含 m4b）、
 * WAV（LIST/INFO / id3 chunk 通常排在 data 块之后）与 TTA（可能在尾部带 ID3v1 / APEv2）
 * ——只读头部永远拿不到。
 */
export const TAIL_FALLBACK_EXTS: readonly string[] = [
  ...TAIL_TAG_EXTS, '.m4a', '.alac', '.m4b', '.wav', '.tta',
]

/** 头部无标签时是否应回退扫描尾部（见 TAIL_FALLBACK_EXTS） */
export function mayHaveTailTags(filePath: string): boolean {
  return TAIL_FALLBACK_EXTS.includes(extensionOf(filePath))
}

/**
 * 头部可能只解析出部分字段、需再读尾部合并的格式：
 * - MKA：Segment Info 的 Title 在头部，完整标签在尾部 Tags；
 * - WAV：INFO 可能排在头部，完整标签或 id3 chunk 在尾部。
 */
export const TAIL_MERGE_EXTS: readonly string[] = ['.mka', '.wav']

/** 即使头部已解析到部分字段，是否仍应读取尾部合并 */
export function shouldMergeTail(filePath: string): boolean {
  return TAIL_MERGE_EXTS.includes(extensionOf(filePath))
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
 * 系统会把它和音频一起转交过来：扫描目录 / 导入时会展开为虚拟曲目入库，
 * 但单独双击时无法直接播放，这里给出引导提示。
 */
export const CUE_EXTS: readonly string[] = ['.cue']

/** 是否为 CUE 分轨索引文件 */
export function isCueFile(filePath: string): boolean {
  return CUE_EXTS.includes(extensionOf(filePath))
}

/** .cue 被双击 / 通过命令行直接打开时的提示：引导用扫描目录方式导入 */
export const CUE_UNSUPPORTED_HINT =
  'CUE 分轨请通过「添加文件夹」导入：应用会自动按 .cue 拆分为虚拟曲目，无需预先拆轨'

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
  '.m4b': 'audio/mp4',
  '.aif': 'audio/aiff',
  '.aifc': 'audio/aiff',
  '.oga': 'audio/ogg',
  '.wv': 'audio/x-wavpack',
  '.tak': 'audio/x-tak',
  '.tta': 'audio/x-tta',
  '.mpc': 'audio/x-musepack',
  '.caf': 'audio/x-caf',
  '.ac3': 'audio/ac3',
  '.dts': 'audio/vnd.dts',
}

/** 取音频 MIME；非白名单格式或表内缺失时回退 octet-stream */
export function audioMimeOf(filePath: string): string {
  return AUDIO_MIME[extensionOf(filePath)] ?? 'application/octet-stream'
}

/**
 * 旧 Web Audio 引擎（HTML5 <audio>）无法解码的格式。
 *
 * Chromium 内置解码器只覆盖 MP3 / AAC(MP4) / FLAC / OGG(Vorbis/Opus) / WAV(PCM)，
 * 下列格式播放必失败：WMA / APE / DSD(.dsf/.dff) / Matroska(.mka)、
 * WavPack / TAK / TTA / Musepack / CAF、AC3 / DTS（Electron 未带专有解码器）、
 * AIFF 家族与 ALAC（'.alac' 显式扩展名）。
 * 这些格式只有 mpv 引擎（内置 ffmpeg）能解码，旧引擎加载前即 fail-fast
 * 并引导切换，避免白读几百 MB 的文件字节后才报一个不可读的解码错误。
 */
export const LEGACY_UNSUPPORTED_EXTS: readonly string[] = [
  '.wma', '.ape', '.dsf', '.dff', '.mka',
  '.wv', '.tak', '.tta', '.mpc', '.caf',
  '.ac3', '.dts',
  '.aiff', '.aif', '.aifc', '.alac',
]

const LEGACY_UNSUPPORTED_SET: ReadonlySet<string> = new Set(LEGACY_UNSUPPORTED_EXTS)

/** 该文件是否为旧 Web Audio 引擎无法解码的格式（仅看扩展名） */
export function isLegacyUnsupported(filePath: string): boolean {
  return LEGACY_UNSUPPORTED_SET.has(extensionOf(filePath))
}

/** mpv 引擎支持、旧引擎不支持的格式说明（设置页提示用，与上表保持同源） */
export const LEGACY_UNSUPPORTED_HINT =
  '旧 Web Audio 引擎无法解码 WMA / APE / DSD(.dsf/.dff) / MKA / WV / AIFF 等格式，' +
  '播放这些文件会提示切换引擎；如需播放请将播放引擎切换为 mpv（设置 → 音质与输出）'
