/**
 * PluginSettingsPanel - 设置页「插件」区块
 *
 * 从 SettingsView 拆出为独立组件：
 * - 便于用真实 DOM 渲染测试配置表单（C3）、移除 / 重新安装（C4）与健康汇总（C5）；
 * - 订阅 PluginManager.onStateChange 实时刷新（启用 / 停用 / 配置保存 / 移除 / 安装）。
 */

import React from 'react'
import { PluginManager } from '@/plugins/PluginManager'
import { PLUGIN_PERMISSION_LABELS, PluginStatus } from '@/plugins/interfaces'
import { getBuiltinPluginsInfo, installBuiltinPlugin } from '@/plugins/registry'
import { buildPluginDataPackage, importPluginData } from '@/plugins/pluginDataTransfer'

const emptyHintStyle: React.CSSProperties = {
  fontSize: 'var(--fs-sm)',
  color: 'var(--text-muted)',
  lineHeight: 1.6,
  marginBottom: 8,
}

const checkboxStyle: React.CSSProperties = {
  width: 16,
  height: 16,
  accentColor: 'var(--accent)',
  flexShrink: 0,
}

const pluginInputStyle: React.CSSProperties = {
  width: 96,
  padding: '3px 8px',
  borderRadius: 6,
  border: '1px solid var(--border-subtle)',
  background: 'var(--glass-base)',
  color: 'var(--text-primary)',
  fontSize: 'var(--fs-xs)',
}

const pluginSmallBtnStyle: React.CSSProperties = {
  background: 'transparent',
  border: '1px solid var(--border-subtle)',
  borderRadius: 4,
  color: 'var(--text-secondary)',
  fontSize: 'var(--fs-xs)',
  padding: '2px 8px',
  cursor: 'pointer',
  flexShrink: 0,
}

const pluginDangerBtnStyle: React.CSSProperties = {
  ...pluginSmallBtnStyle,
  color: 'var(--danger)',
  border: '1px solid color-mix(in srgb, var(--danger) 40%, transparent)',
}

/** 插件数值配置输入：本地草稿避免输入过程中被即时约束打断，失焦 / 回车提交并 clamp 到 schema 区间 */
export function PluginNumberField({ id, value, min, max, step, onCommit }: {
  id: string
  value: number
  min?: number
  max?: number
  step?: number
  onCommit: (value: number) => void
}) {
  // draft 为 null 表示未在编辑，直接显示外部受控值；编辑中保存原始文本，失焦 / 回车再提交 clamp
  const [draft, setDraft] = React.useState<string | null>(null)
  const shown = draft ?? String(value)
  const commit = () => {
    if (draft === null) return
    const num = Number(draft)
    if (draft.trim() === '' || !Number.isFinite(num)) {
      setDraft(null)
      return
    }
    const clamped = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, num))
    setDraft(null)
    if (clamped !== value) onCommit(clamped)
  }
  return (
    <input
      id={id}
      type="number"
      value={shown}
      min={min}
      max={max}
      step={step ?? 'any'}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => { if (e.key === 'Enter') commit() }}
      style={pluginInputStyle}
    />
  )
}

export function PluginSettingsPanel() {
  const pm = PluginManager.getInstance()
  // 插件列表刷新计数器：切换开关 / 状态变化后 +1 触发重渲染，重新读取插件列表
  const [pluginRefresh, setPluginRefresh] = React.useState(0)
  /** 插件操作反馈（核心插件不可停用 / 启用失败原因 / 配置 / 移除与安装结果） */
  const [pluginMsg, setPluginMsg] = React.useState<string | null>(null)
  /** 正在二次确认移除的插件 id */
  const [pluginConfirmRemove, setPluginConfirmRemove] = React.useState<string | null>(null)
  /** 隐藏的插件数据导入文件选择框 */
  const importFileRef = React.useRef<HTMLInputElement | null>(null)

  // 插件注册 / 启用 / 失败 / 配置变化实时驱动重渲染
  React.useEffect(() => pm.onStateChange(() => setPluginRefresh((n) => n + 1)), [pm])

  const pluginList = pm.getAllPlugins()
  void pluginRefresh
  const pluginHealth = pm.getHealth()
  const pluginDisabledCount = Math.max(0, pluginHealth.total - pluginHealth.enabled - pluginHealth.error)
  const removedBuiltins = getBuiltinPluginsInfo().filter((info) => pm.isUninstalled(info.id))

  const handleTogglePlugin = async (id: string, enabled: boolean) => {
    const res = await pm.setEnabled(id, enabled)
    // 核心插件拒绝停用 / 启用失败时把原因回显给用户，避免开关"自己弹回去"却无解释
    setPluginMsg(res.ok ? null : (res.error ?? '插件状态切换失败'))
    setPluginRefresh((n) => n + 1)
  }

  // P1-#2: 插件启用失败后重试（重新走 onLoad + onEnable，并刷新列表）
  const handleRetryPlugin = async (id: string) => {
    const res = await pm.setEnabled(id, true)
    setPluginMsg(res.ok ? null : (res.error ?? '插件启用失败'))
    setPluginRefresh((n) => n + 1)
  }

  /** C3：更新插件配置项（按 configSchema 校验，失败回显原因） */
  const handleUpdatePluginConfig = (id: string, key: string, value: unknown) => {
    const res = pm.updatePluginConfig(id, key, value)
    setPluginMsg(res.ok ? null : (res.error ?? '配置保存失败'))
    setPluginRefresh((n) => n + 1)
  }

  /** C4：移除插件（核心插件由管理器拒绝；移除后可重新安装内置插件） */
  const handleUninstallPlugin = async (id: string, name: string) => {
    const res = await pm.uninstall(id)
    setPluginConfirmRemove(null)
    setPluginMsg(res.ok ? `已移除插件「${name}」，可在下方重新安装内置插件` : (res.error ?? '移除插件失败'))
    setPluginRefresh((n) => n + 1)
  }

  /** C4：重新安装内置插件（注册并自动启用） */
  const handleInstallBuiltin = async (id: string, name: string) => {
    const res = await installBuiltinPlugin(pm, id)
    if (res.ok) {
      setPluginMsg(`已重新安装并启用「${name}」`)
    } else if (res.installed) {
      setPluginMsg(`已重新安装「${name}」，但启用失败：${res.error ?? '未知错误'}`)
    } else {
      setPluginMsg(res.error ?? '安装插件失败')
    }
    setPluginRefresh((n) => n + 1)
  }

  /** 导出插件数据：打包配置与沙盒存储为 JSON（保存对话框由主进程弹出） */
  const handleExportPluginData = async () => {
    const pkg = buildPluginDataPackage(pm)
    const exportPluginData = window.electronAPI?.exportPluginData
    if (typeof exportPluginData !== 'function') {
      setPluginMsg('当前环境不支持导出插件数据（仅桌面端可用）')
      return
    }
    setPluginMsg(null)
    try {
      const path = await exportPluginData(pkg)
      setPluginMsg(path ? `已导出插件数据：${path}（${pkg.plugins.length} 个插件）` : '已取消导出')
    } catch (e) {
      setPluginMsg(`导出插件数据失败：${e instanceof Error ? e.message : String(e)}`)
    }
  }

  /** 导入插件数据：读取 JSON 文件并安全合并写入已注册插件（不加载外部代码） */
  const handleImportPluginDataFile = async (file: File) => {
    try {
      let data: unknown
      try {
        data = JSON.parse(await file.text())
      } catch {
        setPluginMsg('导入插件数据失败：不是有效的 JSON 文件')
        return
      }
      const result = importPluginData(pm, data)
      if (!result.ok) {
        setPluginMsg(`导入插件数据失败：${result.errors.join('；')}`)
        return
      }
      const { stats } = result
      const extras: string[] = []
      if (stats.skippedPlugins.length > 0) extras.push(`跳过未安装插件 ${stats.skippedPlugins.length} 个`)
      if (stats.rejectedConfigKeys.length > 0) extras.push(`忽略不合法配置 ${stats.rejectedConfigKeys.length} 项`)
      setPluginMsg(
        `已导入插件数据：${stats.pluginsApplied} 个插件、配置 ${stats.configKeysApplied} 项、存储 ${stats.storageKeysApplied} 项` +
        (extras.length > 0 ? `（${extras.join('、')}）` : ''),
      )
      setPluginRefresh((n) => n + 1)
    } catch (e) {
      setPluginMsg(`导入插件数据失败：${e instanceof Error ? e.message : String(e)}`)
    }
  }

  return (
    <>
      {/* C5：插件健康汇总（启用 / 未启用 / 异常计数） */}
      <div style={{
        display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap',
        marginBottom: 8, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)',
      }}>
        <span>共 {pluginHealth.total} 个插件</span>
        <span>· 已启用 {pluginHealth.enabled}</span>
        {pluginDisabledCount > 0 && <span>· 未启用 {pluginDisabledCount}</span>}
        {pluginHealth.error > 0 && (
          <span style={{ color: 'var(--danger)' }}>· 异常 {pluginHealth.error}</span>
        )}
        {removedBuiltins.length > 0 && <span>· 已移除 {removedBuiltins.length}</span>}
      </div>
      {pluginList.length === 0 && removedBuiltins.length === 0 && (
        <div style={emptyHintStyle}>暂无已安装插件</div>
      )}
      {/* 插件配置与沙盒数据导出 / 导入（JSON 打包，不加载外部代码） */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
        <button
          type="button"
          onClick={handleExportPluginData}
          title="把各插件的配置与本地存储导出为 JSON 文件"
          style={pluginSmallBtnStyle}
        >
          导出插件数据
        </button>
        <button
          type="button"
          onClick={() => importFileRef.current?.click()}
          title="从 JSON 文件导入插件配置与本地存储（安全合并，不加载外部代码）"
          style={pluginSmallBtnStyle}
        >
          导入插件数据
        </button>
        <input
          ref={importFileRef}
          type="file"
          accept=".json,application/json"
          aria-label="导入插件数据文件"
          style={{ display: 'none' }}
          onChange={(e) => {
            const input = e.currentTarget
            const file = input.files?.[0]
            try {
              input.value = ''
            } catch {
              // file input 清空失败不影响导入
            }
            if (file) void handleImportPluginDataFile(file)
          }}
        />
      </div>
      {pluginMsg && (
        <div role="status" style={{
          marginBottom: 8, padding: '6px 10px', borderRadius: 6,
          fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)',
          background: 'var(--glass-base)', border: '1px solid var(--border-subtle)',
        }}>
          {pluginMsg}
        </div>
      )}
      {pluginList.map((p) => {
        const isError = p.status === PluginStatus.ERROR
        const isCore = p.core
        const isEnabled = p.status === PluginStatus.ENABLED
        const statusLabel = isError || isEnabled
          ? null
          : (p.status === PluginStatus.DISABLED ? '已停用' : '未启用')
        const schemaEntries = Object.entries(p.configSchema)
        return (
          <div key={p.id} style={{ padding: '6px 0' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input
                type="checkbox"
                id={`plugin-toggle-${p.id}`}
                checked={isEnabled}
                disabled={isCore}
                onChange={(e) => handleTogglePlugin(p.id, e.target.checked)}
                title={isCore ? '核心插件：数据被艺人中心、智能播放列表等模块依赖，不可停用' : undefined}
                style={checkboxStyle}
              />
              <label
                htmlFor={`plugin-toggle-${p.id}`}
                style={{ fontSize: 'var(--fs-md)', flex: 1, minWidth: 0, cursor: isCore ? 'default' : 'pointer', color: 'var(--text-primary)' }}
              >
                {p.name}（{p.version}）
              </label>
              {statusLabel && (
                <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', flexShrink: 0 }}>
                  {statusLabel}
                </span>
              )}
              {isCore && (
                <span style={{
                  fontSize: 'var(--fs-xs)', padding: '1px 6px', borderRadius: 4,
                  background: 'var(--accent-light)', color: 'var(--accent)',
                  border: '1px solid var(--border-accent)', flexShrink: 0,
                }}>
                  核心
                </span>
              )}
              {/* P1-#2: 启用失败 → 红色徽标 + 重试按钮，失败原因换行展示 */}
              {isError && (
                <>
                  <span style={{
                    fontSize: 'var(--fs-xs)', padding: '1px 6px', borderRadius: 4,
                    background: 'var(--danger-bg-strong)', color: 'var(--danger)',
                    border: '1px solid color-mix(in srgb, var(--danger) 40%, transparent)',
                    flexShrink: 0,
                  }}>
                    异常
                  </span>
                  <button
                    type="button"
                    onClick={() => handleRetryPlugin(p.id)}
                    title="重新启用该插件"
                    style={{
                      background: 'transparent', border: '1px solid var(--border-accent)',
                      borderRadius: 4, color: 'var(--accent)', fontSize: 'var(--fs-xs)',
                      padding: '2px 8px', cursor: 'pointer', flexShrink: 0,
                    }}
                  >
                    重试
                  </button>
                </>
              )}
              {/* C4：非核心插件支持移除（二次确认），移除后可在下方重新安装内置插件 */}
              {!isCore && (
                pluginConfirmRemove === p.id ? (
                  <span style={{ display: 'inline-flex', gap: 4, flexShrink: 0 }}>
                    <button
                      type="button"
                      onClick={() => handleUninstallPlugin(p.id, p.name)}
                      title="确认移除该插件并清理其本地数据"
                      style={pluginDangerBtnStyle}
                    >
                      确认移除
                    </button>
                    <button
                      type="button"
                      onClick={() => setPluginConfirmRemove(null)}
                      style={pluginSmallBtnStyle}
                    >
                      取消
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => { setPluginConfirmRemove(p.id); setPluginMsg(null) }}
                    title="移除该插件（可在下方重新安装内置插件）"
                    style={pluginSmallBtnStyle}
                  >
                    移除
                  </button>
                )
              )}
            </div>
            {isError && p.error && (
              <div style={{
                marginTop: 6, marginLeft: 24,
                fontSize: 'var(--fs-xs)', color: 'var(--danger)', background: 'var(--danger-bg)',
                borderRadius: 4, padding: '4px 8px',
                border: '1px solid color-mix(in srgb, var(--danger) 40%, transparent)', wordBreak: 'break-all',
              }}
              title={p.error}
              >
                {p.error}
              </div>
            )}
            <div style={{
              marginTop: 4, marginLeft: 24,
              fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', lineHeight: 1.6,
            }}>
              {p.description}
              <span>
                {' · '}权限：{p.permissions.length > 0
                  ? p.permissions.map((perm) => PLUGIN_PERMISSION_LABELS[perm] ?? perm).join('、')
                  : '无'}
              </span>
            </div>
            {/* C3：configSchema 驱动的插件参数表单 */}
            {schemaEntries.length > 0 && (
              <div style={{
                marginTop: 8, marginLeft: 24,
                display: 'flex', flexDirection: 'column', gap: 6,
                padding: '8px 10px', borderRadius: 8,
                background: 'var(--glass-base)', border: '1px solid var(--border-subtle)',
              }}>
                {schemaEntries.map(([key, schema]) => {
                  const inputId = `plugin-cfg-${p.id}-${key}`
                  const rawValue = p.config[key]
                  const value = rawValue !== undefined ? rawValue : schema.default
                  return (
                    <div
                      key={key}
                      style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)' }}
                    >
                      <label htmlFor={inputId} style={{ flex: 1, minWidth: 0 }}>{schema.label}</label>
                      {schema.type === 'boolean' ? (
                        <input
                          id={inputId}
                          type="checkbox"
                          checked={Boolean(value)}
                          onChange={(e) => handleUpdatePluginConfig(p.id, key, e.target.checked)}
                          style={checkboxStyle}
                        />
                      ) : schema.type === 'number' ? (
                        <PluginNumberField
                          id={inputId}
                          value={typeof value === 'number' && Number.isFinite(value) ? value : Number(schema.default) || 0}
                          min={schema.min}
                          max={schema.max}
                          step={schema.step}
                          onCommit={(next) => handleUpdatePluginConfig(p.id, key, next)}
                        />
                      ) : schema.type === 'string' ? (
                        <input
                          id={inputId}
                          type="text"
                          value={String(value ?? '')}
                          onChange={(e) => handleUpdatePluginConfig(p.id, key, e.target.value)}
                          style={{ ...pluginInputStyle, width: 140 }}
                        />
                      ) : (
                        <span style={{ color: 'var(--text-muted)' }}>{String(value ?? '')}</span>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )
      })}
      {/* C4：已移除的内置插件可重新安装 */}
      {removedBuiltins.length > 0 && (
        <div style={{ marginTop: 12, paddingTop: 10, borderTop: '1px dashed var(--border-subtle)' }}>
          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginBottom: 4 }}>
            已移除的内置插件
          </div>
          {removedBuiltins.map((info) => (
            <div key={info.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0' }}>
              <span style={{ flex: 1, minWidth: 0, fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)' }}>
                {info.name}
              </span>
              <button
                type="button"
                onClick={() => handleInstallBuiltin(info.id, info.name)}
                title="重新安装并启用该内置插件"
                style={pluginSmallBtnStyle}
              >
                重新安装
              </button>
            </div>
          ))}
        </div>
      )}
    </>
  )
}
