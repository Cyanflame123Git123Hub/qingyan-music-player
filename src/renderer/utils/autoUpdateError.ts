/**
 * 自动更新错误文案本地化
 *
 * electron-updater 抛出的错误多为英文原文（含 URL / 底层网络错误），直接展示在中文界面里可读性差。
 * 命中常见模式时给出中文原因；未命中保留原文并截断超长内容（完整原文可由 UI title 展示）。
 */

const MAX_DETAIL_LENGTH = 120

function clip(text: string): string {
  return text.length > MAX_DETAIL_LENGTH ? `${text.slice(0, MAX_DETAIL_LENGTH)}…` : text
}

export function formatAutoUpdateError(raw?: string | null): string {
  const text = (raw ?? '').trim()
  if (!text) return '未知错误'
  const lower = text.toLowerCase()
  if (/enotfound|econnrefused|etimedout|econnreset|net::err|network|socket hang up|fetch failed|getaddrinfo/.test(lower)) {
    return '网络连接失败，请检查网络后重试'
  }
  if (/\b404\b/.test(text)) return '更新源未找到对应的版本文件（404）'
  if (/\b403\b/.test(text)) return '更新源拒绝访问（403）'
  if (/sha512|sha256|checksum/.test(lower)) return '安装包校验失败，文件可能已损坏，请重试'
  if (/publisher|signature|signer|certificate|cert\b/.test(lower)) return '安装包签名校验失败，已阻止更新'
  if (/enospc|no space|disk full|insufficient space/.test(lower)) return '磁盘空间不足，无法完成更新'
  return clip(text)
}
