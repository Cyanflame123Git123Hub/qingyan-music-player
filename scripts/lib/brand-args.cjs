/**
 * 安装前（构建期）品牌参数解析与安全校验
 *
 * 与 src/main/branding.ts 的 validateAppName 保持同源规则：应用名会直接成为
 * EXE 名、安装目录名与快捷方式文件名，非法字符/保留名会导致 electron-builder
 * 写出失败或路径穿越。解析结果以数组形式交给 electron-builder，杜绝 shell 拼接。
 */

const fs = require('fs')
const path = require('path')

const INVALID_WIN_NAME_CHARS = /[<>:"/\\|?*\x00-\x1F]/
const RESERVED_WIN_NAMES = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)/i
const ALLOWED_ICON_EXTS = new Set(['.ico', '.png'])

/** 校验构建期应用名；返回错误文案，null 表示合法 */
function validateBuildAppName(raw) {
  const trimmed = String(raw ?? '').trim()
  if (trimmed.length === 0) return '应用名称不能为空'
  if (trimmed.length > 60) return '应用名称过长（最多 60 字符）'
  if (INVALID_WIN_NAME_CHARS.test(trimmed)) return '应用名称不能包含 < > : " / \\ | ? * 等字符'
  if (RESERVED_WIN_NAMES.test(trimmed)) return '应用名称不能使用系统保留名（CON/PRN/AUX/NUL/COM1-9/LPT1-9）'
  if (trimmed.endsWith('.')) return '应用名称不能以点号结尾'
  return null
}

/**
 * 解析 --app-name="..." --app-icon=path
 * @param {string[]} argv 通常 process.argv.slice(2)
 * @param {string} projectRoot 项目根目录（相对图标路径的基准）
 * @returns {{ appName?: string, iconPath?: string, errors: string[] }}
 */
function parseBuildBrandArgs(argv, projectRoot) {
  const args = Array.isArray(argv) ? argv : []
  const result = { appName: undefined, iconPath: undefined, errors: [] }

  const appNameArg = args.find((a) => a.startsWith('--app-name='))
  if (appNameArg) {
    const raw = appNameArg.slice('--app-name='.length).trim()
    const error = validateBuildAppName(raw)
    if (error) result.errors.push(`--app-name 无效：${error}`)
    else result.appName = raw
  }

  const appIconArg = args.find((a) => a.startsWith('--app-icon='))
  if (appIconArg) {
    const raw = appIconArg.slice('--app-icon='.length).trim()
    if (!raw) {
      result.errors.push('--app-icon 不能为空')
    } else {
      const resolved = path.resolve(projectRoot, raw)
      if (!fs.existsSync(resolved)) {
        result.errors.push(`--app-icon 文件不存在：${resolved}`)
      } else if (!ALLOWED_ICON_EXTS.has(path.extname(resolved).toLowerCase())) {
        result.errors.push(`--app-icon 仅支持 .ico / .png：${resolved}`)
      } else if (!fs.statSync(resolved).isFile()) {
        result.errors.push(`--app-icon 不是文件：${resolved}`)
      } else {
        result.iconPath = resolved
      }
    }
  }

  return result
}

module.exports = { validateBuildAppName, parseBuildBrandArgs }
