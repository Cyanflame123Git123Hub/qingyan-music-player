/**
 * 歌词格式单一真源（主进程与渲染层共用）
 *
 * 背景：歌词扩展名判定曾散落多份副本（renderer/utils/inferLyricPath 的候选推断、
 * main/open-files 的双击分流、歌词存在性探测的正则），扩展格式要逐处补。
 * 现在扩展名判定统一从这里派生，仅做纯字符串处理，不依赖 node:path。
 *
 * 格式口径（9.10.2）：
 * - `.lrc` 增强 LRC（含行内 `<mm:ss.xx>` 逐字标签）：读写
 * - `.txt` / `.md` 纯文本：读写（.txt 需编码嗅探；.md 去标记为可选增强）
 * - `.docx` / `.pdf` 只读文本提取：只读导入，不写回原文件，不注册系统文件关联
 */

import { extensionOf } from './audio-formats'

/**
 * 支持的歌词扩展名（含点，小写）。
 * 顺序即「同名歌词」候选探测优先级：.lrc > .txt > .docx > .pdf > .md
 */
export const LYRIC_EXTS: readonly string[] = ['.lrc', '.txt', '.docx', '.pdf', '.md']

/** 可直接按纯文本读写的歌词格式（.md 视作纯文本，去标记为可选增强） */
export const EDITABLE_LYRIC_EXTS: readonly string[] = ['.lrc', '.txt', '.md']

/** 需要主进程提取文本的只读格式（不写回原文件，不注册系统文件关联） */
export const EXTRACTABLE_LYRIC_EXTS: readonly string[] = ['.docx', '.pdf']

const LYRIC_EXT_SET: ReadonlySet<string> = new Set(LYRIC_EXTS)
const EDITABLE_LYRIC_EXT_SET: ReadonlySet<string> = new Set(EDITABLE_LYRIC_EXTS)
const EXTRACTABLE_LYRIC_EXT_SET: ReadonlySet<string> = new Set(EXTRACTABLE_LYRIC_EXTS)

/** 是否任一受支持歌词格式（5 种） */
export function isLyricFile(filePath: string): boolean {
  return LYRIC_EXT_SET.has(extensionOf(filePath))
}

/** 是否可直接按文本读写（.lrc / .txt / .md） */
export function isEditableLyric(filePath: string): boolean {
  return EDITABLE_LYRIC_EXT_SET.has(extensionOf(filePath))
}

/** 是否只读提取格式（.docx / .pdf），需主进程提取文本 */
export function isExtractableLyric(filePath: string): boolean {
  return EXTRACTABLE_LYRIC_EXT_SET.has(extensionOf(filePath))
}

/**
 * 取路径的歌词扩展名（小写含点）；非歌词格式返回空串。
 */
export function lyricExtensionOf(filePath: string): string {
  const ext = extensionOf(filePath)
  return LYRIC_EXT_SET.has(ext) ? ext : ''
}
