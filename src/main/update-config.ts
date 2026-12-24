/**
 * 自动更新配置判定（纯逻辑，不依赖 electron，可单测）
 *
 * 两道门：
 * 1) 更新源必须 https。generic provider 走明文 http 时，链路上的任何人都能替换
 *    `latest.yml` 与安装包，等于把「远程执行」交给网络中间人；
 * 2) 发布者名称不能缺。electron-updater 在 Windows 上以 app-update.yml 的
 *    `publisherName` 为基准校验安装包签名，字段缺失时它直接跳过校验（返回 null），
 *    篡改过的安装包会被照常安装。未签名分发是常见状态，故这里不阻断更新，
 *    但必须把「签名校验未生效」写进日志，不能悄无声息。
 */

/** 更新源判定结果 */
export type UpdateFeedCheck =
  | { ok: true; url: string }
  | { ok: false; reason: string }

/**
 * 校验更新源：非空、可解析、且必须是 https。
 * 返回的 url 已 trim，用于 setFeedURL。
 */
export function checkUpdateFeedUrl(raw: string | undefined | null): UpdateFeedCheck {
  const value = typeof raw === 'string' ? raw.trim() : ''
  if (value === '') {
    return { ok: false, reason: '未配置更新源（MUSIC_PLAYER_UPDATE_FEED_URL）' }
  }
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return { ok: false, reason: `更新源不是合法 URL：${value}` }
  }
  if (parsed.protocol !== 'https:') {
    return {
      ok: false,
      reason: `更新源必须使用 https，拒绝 ${parsed.protocol}//${parsed.host || value}`,
    }
  }
  return { ok: true, url: value }
}

/**
 * 从 app-update.yml 里取 publisherName。
 *
 * 只做单行键值解析（不引 yaml 依赖）：electron-builder 写出的结构是扁平键值，
 * 值可能带单 / 双引号。缺失或空值返回 null——这正是「签名校验会被跳过」的信号。
 */
export function publisherNameFromUpdateConfig(yaml: string | null | undefined): string | null {
  if (typeof yaml !== 'string' || yaml === '') return null
  const match = /^\s*publisherName\s*:\s*(.+?)\s*$/m.exec(yaml)
  if (!match) return null
  const value = match[1].replace(/^(['"])(.*)\1$/, '$2').trim()
  return value === '' ? null : value
}

/** 自动更新的最终决策 */
export interface UpdateSecurityDecision {
  /** 是否启用自动更新 */
  enabled: boolean
  /** 启用时的更新源 */
  feedUrl?: string
  /** 未启用的原因（必须写日志，避免自动更新悄悄失效） */
  reason?: string
  /** 不阻断更新、但必须记录的告警 */
  warnings: string[]
}

/**
 * 汇总判定：更新源是否可用 + 签名校验是否真的会生效。
 *
 * @param input.feedUrl 环境变量传入的更新源
 * @param input.updateConfigYaml 打包产物 app-update.yml 内容（不存在传 null）
 */
export function resolveUpdateSecurity(input: {
  feedUrl: string | undefined | null
  updateConfigYaml: string | null | undefined
}): UpdateSecurityDecision {
  const feed = checkUpdateFeedUrl(input.feedUrl)
  if (!feed.ok) return { enabled: false, reason: feed.reason, warnings: [] }

  const warnings: string[] = []
  if (publisherNameFromUpdateConfig(input.updateConfigYaml) === null) {
    warnings.push(
      '更新包签名校验未生效：app-update.yml 缺少 publisherName（未签名构建会直接跳过签名校验）',
    )
  }
  return { enabled: true, feedUrl: feed.url, warnings }
}
