/**
 * CSP 内联脚本哈希一致性单测
 *
 * index.html / mini.html 的 CSP 用固定 sha256 白名单放行首帧防闪烁内联脚本。
 * 该哈希与脚本内容强耦合：改动脚本而忘更新哈希时，Chromium 会静默拦截脚本
 * （症状仅为主题首帧闪烁，极难察觉）。本测试读取真实 HTML，重算内联脚本
 * sha256 并与 CSP 声明逐一比对，锁定「哈希与脚本同步」与「两份 CSP 同步」。
 *
 * 背景：docs/可视化构建后不显示排查手册.md P1-1 隐患 1。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { createHash } from 'crypto'
import { dirname, resolve } from 'path'
import { fileURLToPath } from 'url'

/** 仓库根（tests/unit → 上溯两层） */
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

/** 需要锁定的渲染入口 HTML（新增入口页面时必须同步加入） */
const HTML_FILES = [
  'src/renderer/index.html',
  'src/renderer/mini.html',
  'src/renderer/desktop-background.html',
] as const

interface CspInfo {
  /** CSP meta 的 content 属性全文 */
  content: string
  /** CSP script-src 中声明的 sha256-xxx 哈希（可能多个，取集合） */
  declaredHashes: string[]
  /** 首个无属性内联 <script> 的文本（防闪烁脚本） */
  inlineScript: string
}

function readCspInfo(relPath: string): CspInfo {
  const html = readFileSync(resolve(ROOT, relPath), 'utf8')
  const meta = html.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/)
  if (!meta) throw new Error(`${relPath} 未找到 CSP meta 标签`)
  const declaredHashes = [...meta[1].matchAll(/'sha256-([A-Za-z0-9+/=]+)'/g)].map((m) => m[1])
  // 防闪烁脚本：无属性的 <script>（module 入口脚本带 type="src"，不会被误匹配）
  const inline = html.match(/<script>([\s\S]*?)<\/script>/)
  if (!inline) throw new Error(`${relPath} 未找到内联脚本`)
  return { content: meta[1], declaredHashes, inlineScript: inline[1] }
}

/** 实际计算内联脚本 sha256（base64），与 CSP 声明同构 */
function computeHash(inlineScript: string): string {
  return createHash('sha256').update(inlineScript, 'utf8').digest('base64')
}

describe('CSP 内联脚本哈希一致性', () => {
  it.each(HTML_FILES)('%s：CSP 声明的 sha256 与内联脚本实际哈希一致', (relPath) => {
    const info = readCspInfo(relPath)
    // 前置：必须存在哈希声明与内联脚本（缺失时上面已抛错，这里防御性断言语义）
    expect(info.declaredHashes.length).toBeGreaterThan(0)
    expect(info.inlineScript).toContain('localStorage')

    const actual = computeHash(info.inlineScript)
    // 内联脚本只有一个：其哈希必须命中 CSP 声明集合，否则脚本被静默拦截
    expect(info.declaredHashes).toContain(actual)
  })

  it('所有 HTML 的 CSP 完全一致（协议放行/哈希同步更新）', () => {
    const infos = HTML_FILES.map((f) => readCspInfo(f))
    // 历史教训：只改 index.html 不改 mini.html 导致迷你窗口封面被拦
    for (const info of infos.slice(1)) {
      expect(info.content).toBe(infos[0].content)
    }
  })

  it('渲染入口 HTML 不包含内联 <style>（规避 vite html-inline-proxy 偶发构建失败）', () => {
    for (const rel of HTML_FILES) {
      // 先剥离 HTML 注释（注释中可能说明“原内联 <style>”文字）
      const html = readFileSync(resolve(ROOT, rel), 'utf8').replace(/<!--[\s\S]*?-->/g, '')
      expect(html, `${rel} 含内联 <style>，请外链化`).not.toMatch(/<style\b/i)
    }
  })

  it('CSP 放行可视化/封面的必需协议（blob: 与 local-media:）', () => {
    const { content } = readCspInfo('src/renderer/index.html')
    // media-src：音频 Blob objectURL（频谱链路）+ local-media 回退（大文件场景）
    const mediaSrc = content.match(/media-src ([^;]+);/)?.[1] ?? ''
    expect(mediaSrc).toContain('blob:')
    expect(mediaSrc).toContain('local-media:')
    // img-src：封面图库 / 频谱背景着色路径
    const imgSrc = content.match(/img-src ([^;]+);/)?.[1] ?? ''
    expect(imgSrc).toContain('blob:')
    expect(imgSrc).toContain('local-media:')
  })

  it('脚本变更而哈希未更新时测试必须失败（防回归自检）', () => {
    const info = readCspInfo('src/renderer/index.html')
    // 模拟「改了脚本忘改哈希」：在脚本尾部追加一个字符，重算哈希应不再命中声明集合
    const tampered = computeHash(info.inlineScript + ' ')
    expect(info.declaredHashes).not.toContain(tampered)
  })
})
