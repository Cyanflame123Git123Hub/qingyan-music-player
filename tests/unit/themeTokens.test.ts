/**
 * 主题令牌审计测试
 *
 * 1. 明暗主题令牌对等：亮色块重定义的主题相关令牌必须存在于 :root（防笔误）
 * 2. 预设块完整性：每个 [data-preset] 块必须覆盖核心背景三元组
 * 3. 禁用硬编码：src/renderer 的 ts/tsx 中不得出现已知硬编码颜色字面量
 * 4. 字号令牌化：tsx 中 fontSize 只允许 var(--fs-*)
 * 5. 对比度 AA：text-primary/secondary/muted 与 bg-primary 对比度 ≥ 4.5:1
 * 6. CSP 哈希同步：index.html/mini.html 内联防闪烁脚本哈希必须出现在 CSP meta 中
 * 7. 下拉框配色：根节点 color-scheme 与全局 select/option 规则保证深色弹层可读
 */

import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, extname } from 'node:path'
import { createHash } from 'node:crypto'

// vitest 以项目根为 cwd（happy-dom 下 import.meta.url 非 file scheme，不可用）
const ROOT = process.cwd()
const RENDERER = join(ROOT, 'src/renderer')
const css = readFileSync(join(RENDERER, 'index.css'), 'utf8')

// ── 工具 ──────────────────────────────────────────────────────────────────

/** 提取指定 CSS 块内定义的变量名集合 */
function extractVars(block: string): Set<string> {
  const vars = new Set<string>()
  for (const m of block.matchAll(/--([a-z0-9-]+)\s*:/gi)) vars.add(`--${m[1]}`)
  return vars
}

function blockOf(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))
  return m ? m[1] : ''
}

/** 递归收集源码文件 */
function collect(dir: string, exts: string[], out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) collect(p, exts, out)
    else if (exts.includes(extname(p))) out.push(p)
  }
  return out
}

/** WCAG 相对亮度 */
function luminance(hex: string): number {
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  const [r, g, b] = rgb.map((c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(hex1: string, hex2: string): number {
  const [l1, l2] = [luminance(hex1), luminance(hex2)]
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

/** 从 CSS 块取 hex 变量值 */
function hexVar(block: string, name: string): string {
  const m = block.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`))
  if (!m) throw new Error(`令牌 ${name} 未找到 hex 值`)
  return m[1]
}

// ── 1. 明暗令牌对等 ────────────────────────────────────────────────────────

describe('主题令牌对等', () => {
  const rootVars = extractVars(blockOf(':root'))
  const lightVars = extractVars(blockOf("[data-theme='light']"))

  it('亮色块定义的变量必须全部存在于 :root（防笔误）', () => {
    const missing = [...lightVars].filter((v) => !rootVars.has(v))
    expect(missing).toEqual([])
  })

  it('主题相关令牌必须明暗双份定义', () => {
    const themed = [
      '--bg-primary', '--bg-secondary', '--bg-tertiary',
      '--glass-base', '--glass-subtle', '--glass-panel', '--glass-card', '--glass-strong',
      '--border-subtle', '--border-glass', '--border-highlight', '--border-accent',
      '--text-primary', '--text-secondary', '--text-muted',
      '--accent', '--accent-hover', '--accent-glow', '--accent-light', '--accent-soft',
      '--danger', '--danger-bg', '--danger-bg-strong', '--warning-bg',
      '--text-on-accent', '--scrim', '--dyn-bg-veil', '--dyn-bg-filter',
      '--inset-highlight', '--shadow-deep',
    ]
    for (const v of themed) {
      expect(rootVars.has(v), `:root 缺少 ${v}`).toBe(true)
      expect(lightVars.has(v), `light 缺少 ${v}`).toBe(true)
    }
  })

  it('每个预设块覆盖核心背景三元组', () => {
    for (const preset of ['midnight', 'forest', 'sunset']) {
      const block = blockOf(`[data-theme='dark'][data-preset='${preset}']`)
      expect(block, `预设 ${preset} 块不存在`).not.toBe('')
      for (const v of ['--bg-primary', '--bg-secondary', '--bg-tertiary', '--bg-accent-glow', '--accent-soft']) {
        expect(block, `预设 ${preset} 缺少 ${v}`).toContain(v)
      }
    }
  })
})

// ── 2. 禁用硬编码与字号令牌化 ─────────────────────────────────────────────

describe('源码样式审计', () => {
  const tsFiles = collect(RENDERER, ['.ts', '.tsx'])

  const BANNED = [
    '#ff8a8a', '#ff5a5a', '#a29bfe', '#9898b0', '#e8e8f0',
    'rgba(255, 90, 90', 'rgba(255,90,90', 'rgba(239,68,68', 'rgba(255,100,100',
    'rgba(255, 196, 0', 'rgba(12,12,30', 'rgba(12, 12, 30',
    'rgba(162,155,254', 'rgba(162, 155, 254',
    'rgba(0,0,0,0.4', 'rgba(0,0,0,0.5',
    // 阴影内部 alpha 通道（inset 高光 / 外部深阴影）必须使用 --inset-highlight / --shadow-deep
    'rgba(255,255,255,0.06',
    'rgba(255,255,255,0.08',
    'rgba(0,0,0,0.35)',
  ]

  it('ts/tsx 中不得出现已知硬编码颜色字面量', () => {
    const violations: string[] = []
    for (const f of tsFiles) {
      const content = readFileSync(f, 'utf8')
      for (const b of BANNED) {
        if (content.includes(b)) violations.push(`${f.split(/[\\/]/).pop()}: ${b}`)
      }
    }
    expect(violations).toEqual([])
  })

  it('tsx 中 fontSize 仅允许 var(--fs-*)', () => {
    const violations: string[] = []
    // 仅匹配 fontSize 后直接跟数字字面量的形式（var 引用和计算式提取为变量已合规）
    const re = /fontSize:\s*(\d+(\.\d+)?)/g
    for (const f of tsFiles) {
      const content = readFileSync(f, 'utf8')
      for (const m of content.matchAll(re)) {
        violations.push(`${f.split(/[\\/]/).pop()}: fontSize: ${m[1]}px 应使用 var(--fs-*)`)
      }
    }
    expect(violations).toEqual([])
  })
})

// ── 3. 原生下拉框主题配色 ─────────────────────────────────────────────────

describe('原生下拉框主题配色', () => {
  it('根节点与亮色块声明 color-scheme（深色弹层不再白底浅字）', () => {
    expect(blockOf(':root')).toMatch(/color-scheme:\s*dark/)
    expect(blockOf("[data-theme='light']")).toMatch(/color-scheme:\s*light/)
  })

  it('全局 select / option 使用不透明令牌，避免继承半透明玻璃色', () => {
    expect(css).toMatch(/select\s*\{[^}]*background-color:\s*var\(--glass-subtle\)/)
    expect(css).toMatch(/select option\s*\{[^}]*background-color:\s*var\(--bg-secondary\)/)
    expect(css).toMatch(/select option\s*\{[^}]*color:\s*var\(--text-primary\)/)
  })

  it('select 具备 hover / disabled / focus-visible 状态', () => {
    expect(css).toMatch(/select:hover:not\(:disabled\)/)
    expect(css).toMatch(/select:disabled/)
    expect(css).toMatch(/select:focus-visible/)
  })
})

// ── 4. 对比度 AA ──────────────────────────────────────────────────────────

describe('对比度 AA（≥4.5:1）', () => {
  const cases: Array<[string, string]> = [
    [':root', 'dark'],
    ["[data-theme='light']", 'light'],
  ]

  for (const [selector, label] of cases) {
    const block = blockOf(selector)
    const bg = hexVar(block, '--bg-primary')

    it(`${label}: text-primary/secondary/muted vs bg-primary`, () => {
      for (const v of ['--text-primary', '--text-secondary', '--text-muted']) {
        const ratio = contrast(hexVar(block, v), bg)
        expect(ratio, `${label} ${v} 对比度 ${ratio.toFixed(2)} < 4.5`).toBeGreaterThanOrEqual(4.5)
      }
    })

    it(`${label}: danger vs bg-primary`, () => {
      const ratio = contrast(hexVar(block, '--danger'), bg)
      expect(ratio, `${label} --danger 对比度 ${ratio.toFixed(2)} < 4.5`).toBeGreaterThanOrEqual(4.5)
    })
  }
})

// ── 4. CSP 哈希同步 ───────────────────────────────────────────────────────

describe('CSP 防闪烁脚本哈希', () => {
  for (const page of ['index.html', 'mini.html']) {
    it(`${page} 内联脚本哈希出现在 CSP script-src 中`, () => {
      const html = readFileSync(join(RENDERER, page), 'utf8')
      const script = html.match(/<script>(try\{[\s\S]*?\})<\/script>/)
      expect(script, `${page} 未找到防闪烁脚本`).toBeTruthy()
      const hash = 'sha256-' + createHash('sha256').update(script![1], 'utf8').digest('base64')
      expect(html, `${page} CSP 缺少脚本哈希 ${hash}`).toContain(hash)
    })
  }
})
