# 品牌自定义生效范围审核优化文档（自定义名称 / 自定义图标）

> 版本基准：2.3.0 · 审核日期：2026-12-22 · 核心实现：`src/main/branding.ts`
> 持久化：`userData/branding.json`（`branding:get/set/reset` IPC 唯一读写入口）
> 图标资产：`userData/branding-icons/custom-icon.ico`（统一多尺寸 ICO）+ `custom-icon-tray.png`（托盘 24×24 副本）
> 本次触发：用户反馈「显示已保存：应用名与桌面/开始菜单快捷方式已更新，实际只变更了部分」

## 一、生效范围总表（优化后现状）

### 1.1 自定义名称（appName，空 = 回落默认「青焰音乐日记」）

| 生效点 | 层面 | 生效时机 | 实现 | 状态 |
|---|---|---|---|---|
| 页面内标题栏文本 | 渲染层（Titlebar 组件） | 启动加载 + `app:get-info` 重取 | `getEffectiveAppName()`（ipc.ts app:get-info） | ✅ 原有 |
| 主窗口 OS 层标题 | OS（任务栏悬浮 / Alt-Tab / 窗口管理器） | 启动第一帧 + 设置/清除即时 | `createMainWindow setTitle` + `applyBranding setTitle` | ✅ **本次补齐** |
| 托盘 tooltip | OS（悬浮提示） | 托盘创建 + 设置/清除即时 | `setToolTip(getEffectiveAppName())` | ✅ 原有 |
| 桌面 / 开始菜单快捷方式文件名 | OS Shell（.lnk） | 设置/清除/改名即时（`updateShortcuts`）：全量枚举桌面与开始菜单根+一级子目录（覆盖 NSIS 安装器子目录），原地改名并清理所有旧名 .lnk | `shell.writeShortcutLink` + `readShortcutLink` + `trashItem` | ✅ **本次补齐** |
| 「关于」页应用名 | 渲染层（SettingsView） | 挂载/保存后刷新 | `app:get-info` | ✅ 原有 |

**明确不生效（边界）**：
- EXE 本体名 / 安装器 UI 名称 / Windows 任务栏应用分组名：来自构建期 productName（安装前自定义通道 `--app-name`），**运行时不可变**——Electron 无运行时改进程名的 API
- 迷你窗口：`skipTaskbar: true` 无 OS 暴露面，名称不适用
- 全局快捷键提示、通知内容：不携带应用名，不适用

### 1.2 自定义图标（iconPath，空 = 回落构建图标）

| 生效点 | 层面 | 生效时机 | 实现 | 状态 |
|---|---|---|---|---|
| 托盘图标 | OS（系统通知栏） | 托盘创建 + 设置/清除/播放态切换即时 | `getCustomTrayIcon()`（24×24 PNG 副本优先），全程生效（播放/暂停一致） | ✅ 上轮修复 |
| 主窗口任务栏图标 | OS（任务栏 / Alt-Tab） | 启动（`getTaskbarIconPath` 为构建图标）+ 设置/清除即时（清除时回落构建图标，无需重启） | `applyBranding → win.setIcon(custom-icon.ico / getTaskbarIconPath())` | ✅ **本次补齐回落** |
| 桌面 / 开始菜单快捷方式图标 | OS Shell（.lnk icon 字段） | 设置/更换/清除即时（iconChanged 触发重写），含安装器子目录入口 | PNG→多尺寸 ICO 转码后写入（仅 .ico 可作 .lnk 图标） | ✅ **本次补齐子目录** |
| 旧数据兼容 | 持久化 | 启动一次性迁移（PNG 副本 → 统一 ICO + 补写快捷方式），幂等 | `migrateLegacyPngIcon` | ✅ 上轮修复 |

**明确不生效（边界）**：
- EXE 本体 / 安装器 / 卸载器图标：构建期（`--app-icon`），运行时不可变
- 迷你窗口：`skipTaskbar: true`，无独立任务栏图标面
- Windows 资源管理器文件关联图标（.mp3 等扩展名）：来自安装器注册表，运行时不可变
- Chromium 端 ICO 解码统一按 256px 期望尺寸：托盘因此走 24×24 PNG 副本而非 ICO 文件（explorer/快捷方式原生按 DPI 选档不受影响）

## 二、判定标准与优先级规则（无歧义 / 无重叠 / 无遗漏）

**R1 名称解析规则（单一函数）**：所有消费点一律经 `getEffectiveAppName()`：
`custom appName（trim 非空）→ 默认「青焰音乐日记」`。禁止各处自行回落（已达成：grep 确认全部消费点收敛于该函数）。

**R2 图标解析规则（按消费面分派）**：
- 托盘面：`getCustomTrayIcon()` = `custom-icon-tray.png（存在时）→ custom-icon.ico → null（未自定义）`，null 时按播放态回落（playing → icon-playing.png / idle → icon.png）
- 窗口/快捷方式面：`custom-icon.ico`（多尺寸 DIB，快捷方式仅认 .ico）→ 未自定义时不写入（保持安装器默认）

**R3 优先级链**：用户自定义 > 构建期品牌 > 内置默认。三层互不冲突：运行时自定义只覆写运行时可变面；构建期品牌固化于不可变面；二者同名不冲突（EXE 名 vs 窗口标题是不同暴露面）。

**R4 冲突处理**：
- 名称与图标同时变更：`setBranding` 单次调用内合并生效，快捷方式重写一次（任一变更即触发，`iconChanged || 名称变更`）
- 快捷方式写入失败（OneDrive 重定向权限等）：仅告警不阻断运行时生效（writeShortcutLink 环境限制已有记录）
- 图标文件损坏 / 非 PNG 内容：转码失败返回 `{ error }`，保留旧配置不写坏数据

**R5 权限与用户群体**：单机桌面应用，无角色体系；设置项对本机用户全量开放。OS 级权限由目录授权（C3 通道）与文件白名单校验承担（图标源文件读取受 fs:open-files 归一化约束）。

## 三、审核发现与处置

### 3.1 历史处置（2.1.0-alpha）
| # | 发现 | 处置 |
|---|---|---|
| F1 | 主窗口 OS 层标题未应用自定义名 → 任务栏悬浮/Alt-Tab 显示默认名 | ✅ `createMainWindow` 启动即 `setTitle(getEffectiveAppName())`；`applyBranding` 设置/清除即时同步 |
| F2 | 名称/图标生效点散落、边界靠口口相传 | ✅ 本文档收敛为 R1–R5 判定标准与总表 |
| F3 | 窗口 title 与页面 Titlebar 双通道更新 | ✅ 均收敛 `getEffectiveAppName()`；页面侧经 `app:get-info`，保存后 `refreshAppInfo` 主动刷新 |

### 3.2 本次审核（2.3.0，用户反馈「提示已保存但只变更了部分」）
| # | 级别 | 根因 | 处置 |
|---|---|---|---|
| F4 | P0 | **开始菜单快捷方式路径错位**：旧实现只写 `Programs\<appName>.lnk` 根目录，而 NSIS 安装器生成的是 `Programs\<productName>\<productName>.lnk` 子目录 → 旧开始菜单入口完全没变，还多出根目录新项 | `updateShortcuts` 改为全量枚举桌面与开始菜单根+一级子目录（按 `shell.readShortcutLink` 校验 `target === process.execPath`），原地改名并重写图标/描述，保留安装器子目录层级 |
| F5 | P0 | **旧入口清理依赖 `prevAppName`**：首次从默认名改名时 `prevAppName` 为空 → 旧名 .lnk 残留；连续改名 A→B→C 时 A 残留 | 不再依赖 `prevAppName`，按全量枚举结果清理所有指向本应用但名称不符的 .lnk（移入回收站，可恢复） |
| F6 | P0 | **失败被吞导致虚假成功**：`updateShortcuts` 仅 log/warn 后返回 void，UI 无条件显示「已保存：应用名与桌面/开始菜单快捷方式已更新」 | 返回 `ShortcutSyncResult { ok, updated, removed, failed }`；`ThemeView` 按真实结果区分「全部已更新 / 部分未更新 / 全部失败」，失败项以警示色展示原因 |
| F7 | P0 | **名称缺 Windows 文件名校验**：仅校验长度 ≤60，含 `<>:"/\|?*` 或保留名（CON/PRN/COM1…）时 .lnk 写入失败甚至路径穿越 | 新增 `validateAppName()`，前置拦截非法字符、保留名、尾随点，非法输入返回明确 error 且不落盘 |
| F8 | P1 | **清除自定义图标后主窗口任务栏图标不回落**：原仅在 `iconPath` 存在时 `setIcon`，清除后保持旧图标至重启 | `applyBranding` 清除时调用 `win.setIcon(getTaskbarIconPath())` 即时回落 |
| F9 | P1 | **`resetBranding` 条件跳过快捷方式同步**：仅当 `prevName` 非空且非默认名时才调用，只自定义过图标的用户恢复默认后快捷方式图标残留 | 无条件调用 `updateShortcuts(DEFAULT_APP_NAME, undefined)` 并返回同步结果 |

### 3.3 结果反馈契约（R6）
`branding:set` / `branding:reset` 返回值增加可选 `shortcut` 字段：
- `ok: true` → UI 可提示「已更新」
- `ok: false` → 必须列出 `failed`（位置 + 原因），明确区分「运行时已生效」与「快捷方式未更新」
- `error` 非空 → 操作被拒绝，配置未落盘

## 四、验证

- `pnpm type-check`：0 error；`pnpm exec vite build`：三入口全绿
- 新增单测 [brandingShortcuts.test.ts](../tests/unit/brandingShortcuts.test.ts) **8/8**：名称校验、安装器子目录改名、连续改名无残留、非本应用快捷方式不触碰、失败明细回传、图标回落、恢复默认无条件同步
- E2E [branding-icons.spec.ts](../tests/e2e/electron/branding-icons.spec.ts)：ICO 解码/托盘、窗口 OS 标题、Titlebar 被动刷新、图标转码链路。**注意**：该 E2E 沙箱内 `writeShortcutLink` 受 COM 限制不可用，快捷方式逻辑由上述带 mock 的单测覆盖，真机快捷方式写入需在打包安装环境人工复核

## 五、后续迭代注意

1. 新增品牌消费点时必须走 `getEffectiveAppName()` / `getCustomTrayIcon()`，禁止自行读 branding.json（保 R1/R2 单一解析）
2. 新增 OS 暴露面（如未来的系统通知横幅）需同步更新本文档总表并标注「生效时机」列
3. 运行时不可变面（EXE/安装器/卸载器/文件关联图标）变更只能走安装前通道（构建脚本 `--app-name/--app-icon`），勿尝试运行时覆写
4. 快捷方式相关改动须同步补 `brandingShortcuts.test.ts` 断言；遵循 R6 结果反馈契约，禁止吞掉写入失败
5. 桌面被 OneDrive 重定向、公共桌面（Public Desktop）或多用户开始菜单场景，当前仅覆盖当前用户路径，若需支持须扩展 `listShortcutRoots()`
