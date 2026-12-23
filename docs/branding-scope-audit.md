# 品牌自定义生效范围审核优化文档（自定义名称 / 自定义图标）

> 版本基准：2.3.0 · 审核日期：2026-12-22 · 核心实现：`src/main/branding.ts`
> 持久化：`userData/branding.json`（`branding:get/set/reset` IPC 唯一读写入口）
> 图标资产：`userData/branding-icons/custom-icon.ico`（统一多尺寸 ICO）+ `custom-icon-tray.png`（托盘 24×24 副本）
> 本次触发：用户反馈「显示已保存：应用名与桌面/开始菜单快捷方式已更新，实际只变更了部分」
> 当前基线：2.4.0（2026-12-23）；下文结论记录于 2.3.0 审核时点，2.4.0 的品牌 / 弹窗增量见 `CHANGELOG.md`。

## 一、生效范围总表（优化后现状）

### 1.1 自定义名称（appName，空 = 回落默认「青焰音乐日记」）

| 生效点 | 层面 | 生效时机 | 实现 | 状态 |
|---|---|---|---|---|
| 页面内标题栏文本 | 渲染层（Titlebar 组件） | 启动加载 + `app:get-info` 重取 | `getEffectiveAppName()`（ipc.ts app:get-info） | ✅ 原有 |
| 主窗口 OS 层标题 | OS（任务栏悬浮 / Alt-Tab / 窗口管理器） | 启动第一帧 + 设置/清除即时 | `createMainWindow setTitle` + `applyBranding setTitle` | ✅ **本次补齐** |
| 托盘 tooltip | OS（悬浮提示） | 托盘创建 + 设置/清除即时 | `setToolTip(getEffectiveAppName())` | ✅ 原有 |
| 桌面 / 开始菜单快捷方式文件名 | OS Shell（.lnk） | 设置/清除/改名即时（`updateShortcuts`）：全量枚举桌面与开始菜单根+一级子目录（覆盖 NSIS 安装器子目录）+ 公共桌面/公共开始菜单（有入口时），原地改名并 await 清理所有旧名 .lnk | `shell.writeShortcutLink` + `readShortcutLink` + `trashItem` | ✅ **本次补齐** |
| 任务栏固定项名称/图标 | OS Shell（User Pinned\TaskBar .lnk + Taskband 注册表） | 设置/清除/改名即时：**先 `TaskbarUnpin` 取消全部旧固定项并清理残留 .lnk，再写入新名 .lnk 并 `TaskbarPin` 固定新快捷方式**（仅当用户原本有固定项时执行）；继承 AUMID/args | `Shell.Application.InvokeVerb` + `shell.writeShortcutLink` + `SHChangeNotify` | ✅ **本轮补齐** |
| 「关于」页应用名 | 渲染层（SettingsView） | 挂载/保存后刷新 | `app:get-info` | ✅ 原有 |

**明确不生效（边界）**：
- EXE 本体名 / 安装器 UI 名称 / 任务管理器「详细信息」进程名：来自构建期 `productName` 与 EXE 版本资源（`FileDescription`），**运行时不可变**——Windows 进程名由 EXE 文件决定，Node/Electron 无运行时改进程名的 API（`process.title` 在 Windows 上不影响任务管理器显示，见 §3.4）
- 任务栏应用分组 / 跳转列表 / 系统通知来源名：由 `AppUserModelID` 决定，运行时已与 `build.appId` 对齐（见 §3.4），但**不随自定义应用名变化**（自定义名会改变 AUMID 并导致固定项分组分裂）
- 迷你窗口：`skipTaskbar: true` 无 OS 暴露面，名称不适用
- 全局快捷键提示、通知内容：不携带应用名，不适用

### 1.2 自定义图标（iconPath，空 = 回落构建图标）

| 生效点 | 层面 | 生效时机 | 实现 | 状态 |
|---|---|---|---|---|
| 托盘图标 | OS（系统通知栏） | 托盘创建 + 设置/清除/播放态切换即时 | `getCustomTrayIcon()`（24×24 PNG 副本优先），全程生效（播放/暂停一致） | ✅ 上轮修复 |
| 主窗口任务栏图标 | OS（任务栏 / Alt-Tab） | 启动（`getTaskbarIconPath` 为构建图标）+ 设置/清除即时（清除时回落构建图标，无需重启） | `applyBranding → win.setIcon(custom-icon.ico / getTaskbarIconPath())` | ✅ **本次补齐回落** |
| 桌面 / 开始菜单 / 任务栏固定快捷方式图标 | OS Shell（.lnk icon 字段） | 设置/更换/清除即时（iconChanged 触发重写），含安装器子目录、任务栏固定项与公共入口 | PNG→多尺寸 ICO 转码后写入，并**同时设置 `iconIndex: 0`**（Electron 要求二者同设）+ `SHChangeNotify` 刷新 Explorer 缓存；固定项经 unpin→pin 重建 | ✅ **本轮补齐 iconIndex、固定项重建与缓存刷新** |
| 旧数据兼容 | 持久化 | 启动一次性迁移（PNG 副本 → 统一 ICO + 补写快捷方式），幂等 | `migrateLegacyPngIcon` | ✅ 上轮修复 |

**明确不生效（边界）**：
- EXE 本体 / 安装器 / 卸载器图标：构建期（`--app-icon` 同步覆盖 `icon` / `win.icon` / `nsis.installerIcon` / `nsis.uninstallerIcon`），运行时不可变
- 迷你窗口：`skipTaskbar: true`，无独立任务栏图标面
- Windows 资源管理器文件关联图标（.mp3 等扩展名）：来自安装器注册表，运行时不可变
- Chromium 端 ICO 解码统一按 256px 期望尺寸：托盘因此走 24×24 PNG 副本而非 ICO 文件（explorer/快捷方式原生按 DPI 选档不受影响）

## 二、判定标准与优先级规则（无歧义 / 无重叠 / 无遗漏）

**R1 名称解析规则（单一函数）**：所有消费点一律经 `getEffectiveAppName()`：
`custom appName（trim 非空）→ 默认「青焰音乐日记」`。禁止各处自行回落（已达成：grep 确认全部消费点收敛于该函数）。

**R2 图标解析规则（按消费面分派）**：
- 托盘面：`getCustomTrayIcon()` = `custom-icon-tray.png（存在时）→ custom-icon.ico → null（未自定义）`，null 时按播放态回落（playing → icon-playing.png / idle → icon.png）
- 窗口/快捷方式面：`custom-icon.ico`（多尺寸 DIB，快捷方式仅认 .ico）+ `iconIndex: 0`（Electron 要求二者同设）→ 未自定义时不写入（保持安装器默认）

**R3 优先级链**：用户自定义 > 构建期品牌 > 内置默认。三层互不冲突：运行时自定义只覆写运行时可变面；构建期品牌固化于不可变面；二者同名不冲突（EXE 名 vs 窗口标题是不同暴露面）。

**R4 冲突处理**：
- 名称与图标同时变更：`setBranding` 单次调用内合并生效，快捷方式重写一次（任一变更即触发，`iconChanged || 名称变更`）
- 快捷方式写入失败（OneDrive 重定向权限等）：记录 `failed` 明细并经 R6 如实反馈，不阻断标题栏/托盘/任务栏图标等运行时生效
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

### 3.3 本轮复核（通知栏成功、桌面/任务栏未变更）

用户复测反馈「通知栏可以成功变更」，差异定位在 `.lnk` 与 Shell 缓存通道，而非图片转码/权限：

| # | 级别 | 根因 | 处置 |
|---|---|---|---|
| F10 | P0 | **`icon` 未配 `iconIndex`**：Electron `ShortcutDetails` 明确要求 `icon` 与 `iconIndex` 同时设置，只写 `icon` 时 `.lnk` 图标字段被忽略；托盘走 `tray.setImage` 不受影响 → 恰好表现为「通知栏变了、桌面/任务栏没变」 | 写入 `icon` 时同步设置 `iconIndex: 0` |
| F11 | P0 | **未通知 Explorer 刷新图标缓存**：`writeShortcutLink` 只改磁盘不触发 `SHChangeNotify`，Explorer 继续显示旧图标；托盘走 `Shell_NotifyIcon` 即时生效 | 新增 `notifyExplorerShortcutUpdate`，以 PowerShell P/Invoke `SHChangeNotify(SHCNE_UPDATEITEM, SHCNF_PATH)` 逐个通知已更新/已清理路径 |
| F12 | P0 | **任务栏固定项完全未覆盖**：`...\Quick Launch\User Pinned\TaskBar\*.lnk` 是独立于桌面快捷方式的副本，此前只扫桌面与开始菜单；只删文件还会留下 `Taskband` 注册表幽灵项 | 纳入 `listShortcutRoots`（`pinned: true`）：`TaskbarUnpin` 取消全部旧固定项 → 清理残留 .lnk → 写新名 .lnk → `TaskbarPin` 固定新快捷方式；继承 AUMID/args |
| F13 | P0 | **重写 `.lnk` 丢弃系统关联字段**：`replace` 未继承 `appUserModelId` / `args` / `toastActivatorClsid` / `cwd`，导致任务栏分组、跳转列表、通知中心关联失效；改名补写新入口时同样丢失 | `mergeDetails(old)` 统一继承；改名重建时从被清理旧入口继承；`trashItem` 改为 `await`，失败如实写入 `failed` |
| F14 | P1 | **公共桌面/公共开始菜单未覆盖**：管理员「为所有用户安装」时安装器写入 `C:\Users\Public\Desktop` 与 `C:\ProgramData\...\Programs` | 纳入可选 roots（`optional: true`），仅当目录内已有本应用入口时同步，避免普通权限用户每次改品牌都收到权限失败 |

### 3.4 进程名 / AUMID 层核对（针对「同步 `productName` 与 `process.title`」建议）

| 手段 | 在 Windows 上的实际效果 | 项目结论 |
|---|---|---|
| `package.json` → `build.productName` | electron-builder 通过 rcedit 写入 EXE 版本资源（`FileDescription`），决定安装包/EXE 名与任务管理器「详细信息」进程名；`build.win.artifactName` 控制产物文件名 | ✅ 已有 `build.productName: "青焰音乐日记"`；构建脚本已支持 `--app-name` 注入 `--config.productName`（安装前通道） |
| `process.title = '...'`（主进程最顶部） | **无效**：Node 官方文档明确赋值 `process.title` 修改 `ps` 值，"可能不会在进程管理器应用中产生准确标签"；Windows 进程名由 EXE 文件名决定，JS 运行时无法修改。在 Linux/macOS 还会覆盖 `argv` 内存，破坏 `audioFilesFromCommandLine(process.argv)` | ❌ **不采纳**，避免无效代码与跨平台副作用 |
| `app.setName(name)` | 官方明确"仅覆盖 Electron 内部使用的名称，不影响操作系统使用的名称"，且会影响 `userData` 路径解析 | ❌ 不采纳（运行时改名会破坏数据目录稳定性） |
| `app.setAppUserModelId(id)` | 决定任务栏分组、跳转列表、系统通知来源名；**必须与 NSIS 安装器写入快捷方式的 `${APP_ID}`（即 `package.json` 的 `build.appId`）严格一致**，否则固定项与运行窗口分组分裂 | ✅ **本轮补齐**：`index.ts` 启动时调用 `app.setAppUserModelId('com.qingyan.musicplayer')`，与 `build.appId` 一致，开发模式与打包后均生效 |

附：NSIS 安装器由 `WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"` 写入 AUMID；`branding.ts` 重写 `.lnk` 时继承该字段，保证运行时与快捷方式始终同 ID。

### 3.5 结果反馈契约（R6）
`branding:set` / `branding:reset` 返回值增加可选 `shortcut` 字段：
- `ok: true` → UI 可提示「已更新」
- `ok: false` → 必须列出 `failed`（位置 + 原因），明确区分「运行时已生效」与「快捷方式未更新」
- `error` 非空 → 操作被拒绝，配置未落盘

### 3.6 配置项与预期显示结果总表

设自定义应用名为 **「星河音乐」**、自定义图标为 `my-icon.png`（示例值），分别列出两条通道的配置项与预期结果。

#### 表 A · 运行时自定义通道（设置页 → `branding:set` / `branding:reset`）

| 入口 | 所用框架 / 机制 | 涉及配置项（代码位置） | 显示名称配置 | 显示图标配置 | 预期显示结果 |
|---|---|---|---|---|---|
| 桌面快捷方式 | Windows Shell Link（`electron.shell.writeShortcutLink`） | `branding.ts:updateShortcuts` → `listShortcutRoots()` 桌面根 | `.lnk` 文件名 + `description` = `getEffectiveAppName()` | `icon` = `userData/branding-icons/custom-icon.ico` + `iconIndex: 0`；原 AUMID/args 继承 | 桌面上仅存 `星河音乐.lnk`，显示自定义图标、悬浮/描述为「星河音乐」；旧名入口已移入回收站 |
| 开始菜单快捷方式 | Windows Shell Link（含 NSIS 安装器子目录） | `listShortcutRoots()` `Programs` + 一级子目录 + 公共菜单 `optional` | 同上，保留安装器子目录层级 | 同上 | `Programs\青焰音乐日记\星河音乐.lnk` 显示自定义图标与名称，无重复根目录入口 |
| 任务栏固定项 | Windows Shell COM（`Shell.Application.InvokeVerb('TaskbarUnpin'/'TaskbarPin')`）+ `Taskband` 注册表 | `branding.ts:runTaskbarVerb` + `updateShortcuts` pinned 分支 | 先 unpin 旧名项，再 pin 新名 `星河音乐.lnk` | 同上（经 unpin→pin 重建，绕过 Explorer 缓存） | 旧固定项消失、新固定项显示自定义图标；悬浮名称随窗口标题为「星河音乐」；无旧项残留 |
| 通知栏（托盘） | Electron `Tray` API（`Shell_NotifyIcon`） | `tray.ts:createTray` / `ipc.ts:tray:set-playing` / `branding.ts:applyBranding` | `tray.setToolTip(getEffectiveAppName())` | `getCustomTrayIcon()` → `custom-icon-tray.png`（24×24 PNG，由 `buildTrayPngFromImage` 生成） | 系统托盘显示自定义图标（播放/暂停恒定），悬浮提示「星河音乐」 |
| 系统通知（Toast）来源名 | Windows `AppUserModelID`（Electron `app.setAppUserModelId`） | `index.ts:APP_USER_MODEL_ID` = `com.qingyan.musicplayer` | 与 `package.json` `build.appId` 严格一致 | 通知图标沿用 AUMID 注册的 EXE 图标（构建期） | 通知中心来源名与安装器注册一致，不会显示「Electron」；不随运行时改名变化（避免分组分裂） |
| 主窗口标题与任务栏图标 | Electron `BrowserWindow.setTitle` / `setIcon` | `windows.ts:createMainWindow` + `branding.ts:applyBranding` | `getEffectiveAppName()` | `custom-icon.ico`（未自定义回落 `getTaskbarIconPath()`） | 窗口标题栏、Alt-Tab、任务栏悬浮显示「星河音乐」；运行中任务栏图标为自定义图标，清除后即时回落 |

#### 表 B · 构建期品牌通道（`package.json` + `scripts/build-electron.cjs --app-name / --app-icon`）

以 `pnpm run build:win -- --app-name="星河音乐" --app-icon=my-icon.png`（`.png`/`.ico` 均可）为例：

| 入口 | 所用框架 / 机制 | 涉及配置项 | 预期显示结果 |
|---|---|---|---|
| 进程名 / EXE 版本资源 | electron-builder → rcedit 写入 `FileDescription` / `ProductName` | `package.json` `build.productName`；`--app-name` 经 `scripts/lib/brand-args.cjs` 校验后注入 `--config.productName` | 任务管理器「详细信息」进程名、EXE 属性产品名均为「星河音乐」；EXE 名为 `星河音乐.exe` |
| 安装包 / 卸载器 / 主 EXE 图标 | electron-builder NSIS 资源 | `build.icon`、`build.nsis.installerIcon` / `uninstallerIcon`；`--app-icon` 统一转码为 `assets/build/icon.ico` 后注入 `--config.icon` / `--config.win.icon` / `--config.nsis.installerIcon` / `--config.nsis.uninstallerIcon` | 安装器、卸载器、主 EXE 图标统一为自定义图标，PNG 源自动转多尺寸 ICO，无默认图标残留 |
| 安装器侧栏位图 | NSIS MUI2 `installerSidebar` / `uninstallerSidebar` | `scripts/generate-installer-sidebar.cjs` 读 `QY_APP_NAME`（来自 `--app-name`），自适应竖排字号/行距 | 安装向导左侧竖排显示「星河音乐」，长名称不溢出；卸载侧栏仍显示「卸载」 |
| 安装器默认快捷方式 | NSIS `CreateShortCut` + `WinShell::SetLnkAUMI` | `build.nsis.createDesktopShortcut` / `createStartMenuShortcut`、`build.appId` | 首次安装即生成「星河音乐」桌面与开始菜单入口，AUMID = `com.qingyan.musicplayer`，与运行时 `APP_USER_MODEL_ID` 对齐 |
| 任务栏分组 / 通知来源名 | Windows AUMID 注册表 | `build.appId` ↔ `src/main/index.ts:APP_USER_MODEL_ID` | 任务栏分组、跳转列表与通知中心来源名统一指向该应用，不出现「Electron」回退名 |
| 运行时默认名称（未做安装后自定义时） | Vite `define` → `__BUILD_APP_NAME__` | `vite.config.ts` 读 `QY_APP_NAME`；`branding.ts:getDefaultAppName()` 作为 `getEffectiveAppName()` 回落；`transformIndexHtml` 同步 `<title>` | 页面标题栏、主窗口 OS 标题、托盘 tooltip 均显示「星河音乐」，与 EXE/快捷方式同名 |
| 运行时默认图标（未做安装后自定义时） | `scripts/apply-build-brand.cjs` 覆盖随包资源 | `assets/build/icon.ico`、`assets/tray/icon.png`、`assets/tray/icon-playing.png`、`src/renderer/favicon.*` | 托盘通知栏、任务栏回落图标、页面 favicon 与安装器/EXE 图标一致，无须安装后再手动设置 |
| 数据目录稳定性 | Electron `app.getName()` | **不**通过 `extraMetadata` 改写 asar 内 `package.json` 的 `productName`（`build.appId` 也不变） | 自定义品牌构建的 `userData` 路径仍与默认构建一致，老用户升级不丢曲库/设置 |

#### 一致性判定

- **运行时**所有可变入口均收敛于 `getEffectiveAppName()` + `custom-icon.ico` / `custom-icon-tray.png` 单一数据源，因此桌面、开始菜单、任务栏固定项、通知栏、窗口标题显示一致。
- **构建期**所有入口（含运行时默认回落名与默认托盘/标题栏图标）均收敛于 `--app-name` / `--app-icon` 与 `build.appId`，因此进程名、安装器/卸载器/侧栏、托盘、任务栏、快捷方式显示一致。
- 需要**全部入口同名同图标**（含进程名与系统通知来源名）时，使用安装前构建通道 `pnpm run build:win -- --app-name="星河音乐" --app-icon=my-icon.png`；若仅安装后运行时自定义，则进程名/系统通知来源名保持构建期品牌（Windows 机制限制，见 §3.4）。

### 3.7 安装前通道专项审核（2.3.0）

| # | 级别 | 根因 | 处置 |
|---|---|---|---|
| G1 | P0 | **`--app-name` 不作用于运行时默认名**：只经 `--config.productName` 改 EXE/安装器，而 `getEffectiveAppName()` 回落硬编码「青焰音乐日记」→ 构建成「星河音乐」后窗口标题/托盘提示/页面标题栏仍显示默认名 | `QY_APP_NAME` → `vite.config.ts` `__BUILD_APP_NAME__` → `getDefaultAppName()`；`transformIndexHtml` 同步 `<title>`；**不改写 asar 内 package.json 的 productName**，保 `userData` 路径稳定（避免老用户升级丢数据） |
| G2 | P0 | **`--app-icon` 不作用于随包图标资源**：只改 electron-builder 配置，`assets/build/icon.ico` 与 `assets/tray/*.png` 仍是默认 SVG 生成物 → 安装后通知栏、任务栏回落图标仍为默认图标 | 新增 `scripts/apply-build-brand.cjs`，把 `.png`/`.ico` 源统一转码覆盖全部 9 项随包图标资源（EXE/托盘/任务栏/favicon/1024px） |
| G3 | P0（安全） | **命令注入**：`--config.productName="${customName}"`、`--config.icon="${iconPath}"` 直接拼进 `execSync` 字符串，且 `--app-name` 仅 trim 非空无字符校验 | 新增 `scripts/lib/brand-args.cjs` 复用 `validateAppName` 同源规则校验并 fail-fast；electron-builder 改为 `execFileSync(process.execPath, [cli, ...args])` 数组参数，彻底不经 shell |
| G4 | P1 | **安装器侧栏硬编码默认名**：`generate-installer-sidebar.cjs:124` 写死「青焰音乐日记」，且运行在参数解析之前 | 读取 `QY_APP_NAME` 环境变量；竖排字号/行距按字数自适应，长名称不溢出 |
| G5 | P1 | **PNG 图标导致安装器/卸载器不同步**：旧逻辑仅在 `.ico` 时覆盖 `nsis.installerIcon`/`uninstallerIcon`，PNG 只 warn 不阻断 | 源图标统一转码为多尺寸 `assets/build/icon.ico`，electron-builder 各项 icon 配置全部指向该文件，`.png`/`.ico` 结果一致 |
| G6 | P1 | **图标验证只打印不失败**：`requiredIcons` 缺失时仅 `console.error`，仍继续打包 | 累计缺失数，>0 即 `process.exit(1)` fail-fast |
| G7 | P2 | **跨平台脚本恒 Windows**（AUD-018）：`build:mac`/`build:linux` 仍传 `--win`，安装前通道实际仅 Windows 生效 | 已列入 `docs/改进计划.md` A3；本次不改跨平台目标映射 |

### 3.8 内置推荐图标与一键恢复审核（2.3.0）

**新增能力**：设置页「应用品牌」提供 8 枚系统内置推荐图标（🎵 ♬ ♪ ▷ ▶ ❤️ 🎧 💿），点击即用本地 canvas 绘制 256×256 PNG dataURL，经 `branding:set` 新增的 `iconDataUrl` 通道与主进程 `saveIconFromPngDataUrl` 走与用户上传**完全一致**的 `buildIcoFromPng` + `buildTrayPngFromImage` 转码链路；临时源文件 `preset-source.png` 在 `finally` 中删除。用户上传（`.ico / .png`）通道完整保留，切换来源时自动清除 `presetId` 高亮。

**审核发现与处置**：

| # | 级别 | 发现 | 处置 |
|---|---|---|---|
| H1 | P1 | `mergeDetails` 注释写「未自定义图标时清除旧 iconIndex」，代码却继承 `old.iconIndex` → 恢复默认后 `.lnk` 残留自定义图标字段 | 删除该继承分支，`replace` 新建默认图标快捷方式，字段干净 |
| H2 | P1 | `prevAppName` 自 F5 全量枚举清理后已不再被读取，却仍在每次改名时写入 `branding.json` | 停止写入并从 `getBranding()` 移除（旧字段下次保存自然清除） |
| H3 | P1 | 一键恢复只清空 `branding.json`，未删除 `userData/branding-icons/` 下的 `custom-icon.ico` / `custom-icon-tray.png` 副本 | `resetBranding()` 与清除图标分支调用 `cleanupCustomIconFiles()`，连同旧版 `custom-icon.png`、预设临时源一并清理 |
| H4 | P2 | 设置页说明硬编码「恢复默认后还原为青焰音乐日记」，与安装前 `--app-name` 构建的默认名不一致 | 改为动态显示 `appInfo?.name`，并说明安装前通道支持 `.png` |

**一键恢复契约**：`resetBranding()` → 清理图标副本 → 写 `{}` → `applyBranding({})`（标题/托盘/窗口图标回落 `getDefaultAppName()` 与构建图标）→ 无条件 `updateShortcuts(getDefaultAppName(), undefined)`（清理所有本应用旧名/固定项并重建默认入口）→ Explorer 缓存刷新。恢复后 `branding.json` 为 `{}`、图标目录无残留、`.lnk` 无 `icon`/`iconIndex` 字段。

> 注（2.5.4）：内置推荐图标已扩展为「3 枚双音符青焰图片预设 + 8 枚经典 emoji 预设」，详见 3.9。

### 3.9 默认图标焕新、推荐图标重绘与体积优化（2.5.4）

**默认品牌图标焕新（2.5.4）**：
- 设计源统一为「深空青黑玻璃圆角底 + 发光青色单音符 + 暖橙余烬/柔化 S 形火舌 + 受光阴影描边 + 轻微弥散」：[logo.svg](../assets/build/logo.svg)（>48px 完整版）、[logo-sm.svg](../assets/build/logo-sm.svg)（≤48px 小尺寸）、[tray/icon.svg](../assets/tray/icon.svg)、[tray/icon-playing.svg](../assets/tray/icon-playing.svg)、[favicon.svg](../src/renderer/favicon.svg)
- 生成脚本：`pnpm icons`（`generate-icons.cjs` → `generate-ico.cjs` → `generate-tray-icons.cjs`）统一产出 `assets/build/icon-*.png` / `icon.ico`、`assets/tray/*`、`src/renderer/favicon.*` / `apple-touch-icon.png` / `icon-192x192.png` / `icon-512x512.png`；有 sharp 时托盘 fallback 自动跳过，避免 canvas 结果覆盖 SVG 渲染
- 安装 / 卸载向导侧栏：[generate-installer-sidebar.cjs](../scripts/generate-installer-sidebar.cjs) 同步青色音符与配色，竖排名称改为在音符下方与底部标语之间垂直居中（首字与符头保留安全间距，短名称「卸载」不再挤在顶部）
- 体积优化：移除 `logo.svg` 中高熵 `feTurbulence` 霜面颗粒，并在 `generate-icons.cjs` / `generate-ico.cjs` 启用最高无损 PNG 压缩（`compressionLevel: 9` / `adaptiveFiltering` / `effort: 10`）；`icon-1024x1024.png` 约 1.66MB → 约 304KB，`icon.ico` 约 208KB → 约 42KB；`generate-ico.cjs` 日志由 `stat.length` 修正为 `stat.size`（不再输出 `NaN KB`）

**系统推荐图标（2.5.4）**：
- 列表 = 3 枚图片型预设 + 8 枚经典 emoji 预设（保持既有 `presetId` 兼容）：
  - `duo-flame-amber` 双音符·橙焰：双梁青色双音符 + 两侧橙金 S 形火舌
  - `duo-flame-cyan` 双音符·青焰：单梁青色双音符 + 青绿冷焰 + 少量暖橙余烬
  - `duo-flame-ring` 双音符·流光：两枚错落八分音符 + 青蓝→暖金流光带
  - 三枚均与主图标统一深青玻璃底、受光边框与柔化火焰语言，去除原径向碎片火环，38px 推荐位仍可区分
- 资源链路：母稿 [assets/preset-icons](../assets/preset-icons) → `generate-icons.cjs` 输出 256×256 PNG 至 `src/renderer/assets/preset-icons/` → [presetBrandIcons.ts](../src/renderer/utils/presetBrandIcons.ts) 以 `imageUrl` 引用 → [ThemeView.tsx](../src/renderer/components/views/ThemeView.tsx)「个性主题 → 应用品牌 → 系统推荐图标」渲染图片缩略图
- 交互：`renderPresetIconDataUrl` 改为异步（图片预设加载后按 256×256 重绘为 PNG dataURL，emoji 预设保留 canvas 绘制），加载失败就地提示；点击仍走 `branding:set({ iconDataUrl, presetId })` → 主进程统一转 `custom-icon.ico` / `custom-icon-tray.png` 并同步托盘与快捷方式；「一键恢复默认」回到 `assets/build/icon.ico`
- 回归：单测 [presetBrandIcons.test.ts](../tests/unit/presetBrandIcons.test.ts)（3 枚图片预设清单 + emoji 保留 + id 唯一）；E2E [branding-icons.spec.ts](../tests/e2e/electron/branding-icons.spec.ts) 新增「系统推荐图标包含三枚双音符青焰预设，点击即应用并可一键恢复默认」（校验图片真实加载、应用落盘 ICO/托盘、恢复默认）

**2.5.4 验证记录**：
- `pnpm icons`：全部图标 / 侧栏 / 推荐图标生成成功；`icon.ico` 输出 `42.4 KB`，`icon-1024x1024.png` `303.8 KB`
- `pnpm run type-check`、`pnpm run lint`：通过
- 单测：`presetBrandIcons.test.ts` 2/2、`brandBuild.test.ts` 23/23、`aboutViewChangelog.test.ts` 4/4 通过
- E2E：`branding-icons.spec.ts` **5/5** 通过
- `pnpm exec vite build`、`node scripts/verify-version.cjs`（2.5.4）、`node scripts/verify-dist.cjs`：通过

## 四、验证

- `pnpm type-check`：0 error；`pnpm exec vite build`：三入口全绿；`pnpm test`：64/64 文件、725/725 通过
- `QY_APP_NAME="星河音乐" pnpm exec vite build` 实测：主进程 bundle 内嵌「星河音乐」，入口 HTML `<title>星河音乐</title>`；恢复默认构建后回落「青焰音乐日记」
- `applyBrandIconToAssets` 实测：PNG-in-ICO 与经典 BMP DIB ICO 两种源均转出 9 项资源，托盘 24×24 PNG 与 8 档 ICO 像素/尺寸正确
- `src/main/index.ts` 启动时设置 `app.setAppUserModelId('com.qingyan.musicplayer')`，与 `build.appId` 一致；实际通知标题/任务栏分组需在 Windows 真机（含开发模式 `electron .`）复核
- 单测 [brandingShortcuts.test.ts](../tests/unit/brandingShortcuts.test.ts) **19/19**（运行时通道，含预设 dataURL 通道、非法输入拒绝、一键恢复无残留断言）+ [buildBrandArgs.test.ts](../tests/unit/buildBrandArgs.test.ts) **16/16**（安装前通道参数校验与 ICO 帧提取）+ [lyricCardGif.test.ts](../tests/unit/lyricCardGif.test.ts) **5/5**（歌词卡比例与 GIF89a 真解码）
- 构建脚本 `scripts/build-electron.cjs`：参数校验前置、electron-builder 数组参数直调、`--app-icon` 统一转码并覆盖全部 icon 配置，安装器侧栏随 `--app-name` 变化
- E2E [branding-icons.spec.ts](../tests/e2e/electron/branding-icons.spec.ts)：ICO 解码/托盘、窗口 OS 标题、Titlebar 被动刷新、图标转码链路。**注意**：该 E2E 沙箱内 `writeShortcutLink` 受 COM 限制不可用，快捷方式逻辑由上述带 mock 的单测覆盖，真机快捷方式写入需在打包安装环境人工复核

## 五、后续迭代注意

1. 新增品牌消费点时必须走 `getEffectiveAppName()` / `getCustomTrayIcon()`，禁止自行读 branding.json（保 R1/R2 单一解析）
2. 新增 OS 暴露面（如未来的系统通知横幅）需同步更新本文档总表并标注「生效时机」列
3. 运行时不可变面（EXE/进程名/安装器/卸载器/文件关联图标）变更只能走安装前通道（构建脚本 `--app-name/--app-icon`），勿尝试运行时覆写；`--app-name` 的合法性由 `scripts/lib/brand-args.cjs` 统一校验，与运行时 `validateAppName` 同源；**不要**用 `extraMetadata` 改写 asar 内 `package.json` 的 `productName`（会改变 `app.getName()` 与 `userData` 路径导致老用户丢数据）；修改 `build.appId` 时须同步改 `src/main/index.ts` 的 `APP_USER_MODEL_ID`
4. 快捷方式相关改动须同步补 `brandingShortcuts.test.ts` 断言；遵循 R6 结果反馈契约，禁止吞掉写入失败
5. 桌面被 OneDrive 重定向时，需确认 `app.getPath('desktop')` 指向实际重定向目录；公共桌面/公共开始菜单已纳入可选 roots，但写入需管理员权限，失败会如实反馈
6. 任务栏固定项在部分 Windows 版本仍可能因 Explorer 持久化缓存而延迟显示新图标，可右键重新固定或重启资源管理器；任务栏分组绑定 `build.appId`（AUMID），不随运行时自定义应用名变化，改动 `build.appId` 需同时改 `src/main/index.ts` 的 `APP_USER_MODEL_ID`
