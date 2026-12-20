# 青焰音乐日记 Electron 全项目系统审核报告

- **审核日期**：2026-12-21
- **审核基线**：`a8f1674` + 当前工作树全部未提交改动（含新增文件）
- **审核范围**：Renderer、Main、Preload、IPC、文件与协议、插件、数据治理、构建发布、CI、依赖、测试与密钥配置
- **审核方式**：静态调用链审查、敏感信息扫描、真实构建/测试/审计命令、两名独立验证者交叉复核
- **源码处置**：本次仅审核，未修改业务源码或测试源码

## 1. 执行摘要

**发布结论：NO-GO，不建议以当前工作树发布。**

当前版本存在可重复的生产构建失败、CI 打包链缺产物、跨平台脚本目标错误、可自动扩大文件授权根、暂态 I/O 错误可能触发曲库元数据误删、桌面背景无法获得真实频谱，以及 Electron 运行时安全公告等问题。三次 Vite 构建中两次以同一 HTML inline proxy 错误失败、一次成功，构建稳定性不符合发布要求。单元测试有 2 项稳定失败；66 项 Electron E2E 最终为 54 passed、5 failed、3 flaky、1 skipped、3 did not run，整体门禁未通过。

交叉复核后保留 **27 项有效发现**：**High 7 项、Medium 18 项、Low 2 项**。另有 1 项“典型原子替换必致误删”的候选因 Chokidar 默认 `atomic` 补偿而撤回，未计入上述数量；封面替换和迷你展开的两个稳定 E2E 失败被证实主要涉及测试同步/定位器问题，也未被夸大成对应生产逻辑缺陷。

| 等级 | 数量 | 发布含义 |
|---|---:|---|
| High | 7 | 构建/发布阻断、高价值安全边界或核心功能失真，应优先处理 |
| Medium | 18 | 数据完整性、条件性安全、可维护性、性能与测试可靠性问题 |
| Low | 2 | 休眠配置风险或有既有缓解的节能/加固项 |
| **合计** | **27** | **完成 High 与 CI/测试整改并复测前不建议发布** |

### 最需要先处理的事项

1. 定位三次构建中两次出现的同一 HTML inline proxy 错误，将三个入口的生产构建纳入 CI 强制门禁；内联样式是明确报错位置，但尚未被证明是唯一根因。
2. 收紧 `fs:authorize-directory`，授权只能由主进程系统对话框或等价可信流程产生。
3. 将 `ENOENT` 与 `EACCES`、网络盘断连等错误分开，禁止暂态异常触发永久删库。
4. 修复 CI 打包前未生成 `dist`、跨平台脚本始终构建 Windows 的问题。
5. 桌面背景窗口需要真实的跨窗口频谱数据通道，或在无数据时明确标注为装饰效果。
6. 将 Electron 升级到同主线已修复版本（至少 `44.9.1`），再处理开发/构建链漏洞。
7. 修复 2 项稳定单测失败、歌词空态和两项端到端性能 SLA；修正封面/迷你测试的同步与定位器后重跑，确保 3 个 did not run 得到真实结果。

## 2. 项目结构、技术栈与模块边界

### 2.1 目录与职责

| 目录/文件 | 核心职责 |
|---|---|
| `src/main` | Electron 生命周期、窗口/托盘、IPC、路径授权、媒体协议、文件监听、品牌、更新、缓存与巡检 |
| `src/preload/index.ts` | 通过 `contextBridge` 暴露 `window.electronAPI`，是 Renderer 与特权能力之间的统一桥接层 |
| `src/renderer/components` | 主窗口、迷你窗口、桌面背景、播放器、曲库、歌单、歌词、设置与可视化 UI |
| `src/renderer/stores` | Zustand 音频、队列、曲库、设置、UI 等状态与持久化 |
| `src/renderer/services` | 音频、Dexie 曲库、备份恢复、歌词、数据治理与检查 |
| `src/renderer/plugins` | 插件清单、生命周期、沙箱存储/定时器及内置统计、续播、频谱背景插件 |
| `src/shared` | 主进程与渲染进程共享的类型、几何计算和常量 |
| `scripts` | 构建、签名、图标、产物验证、测试基线和发布辅助脚本 |
| `tests/unit` | Vitest + happy-dom 单元/结构守护测试 |
| `tests/e2e` | Playwright 的 Electron 与 Web 两套端到端测试 |
| `.github/workflows` | 静态检查、单测、打包矩阵与发布流程 |

### 2.2 实际版本与兼容性

| 组件 | 实际版本 | 审核结论 |
|---|---:|---|
| Electron | 44.7.0 | 可构建主/preload，但命中运行时安全公告，需升级 |
| React / React DOM | 18.3.1 | 类型检查通过；Hooks  lint 有 4 处依赖/清理警告 |
| TypeScript | 5.9.3 | `strict` 类型检查通过 |
| Vite | 6.4.4 | 三次构建两次以同一 HTML proxy 错误失败、一次成功；版本另命中开发服务器公告 |
| Zustand | 4.5.7 | 持久化字段与备份白名单存在不同步问题 |
| Dexie | 4.4.5 | 曲库完整性自检通过；导入 schema 和误删边界需加强 |
| Chokidar | 5.0.0 | 默认原子写入补偿有效；自定义批处理仍会丢弃超限事件 |
| electron-builder | 26.15.3 | 配置与 CI/脚本调用链存在断点 |
| Vitest / happy-dom | 4.1.11 / 20.14.6 | 首轮 2 项失败；并发 coverage 另有 2 项高负载时序失败待单独复测；happy-dom 公告限于测试边界 |
| Playwright | 1.62.1 | 66 项 Electron E2E：54 passed / 5 failed / 3 flaky / 1 skipped / 3 did not run |
| pnpm | 11.7.0 | Windows 当前依赖可解析；跨平台 `allowBuilds` 仍有未决占位 |

当前 Windows 环境下 TypeScript、ESLint 和依赖安装未发现版本语法不兼容；Node 20 CI 与 pnpm 11 的基本组合可用。但 macOS/Linux 的构建和依赖脚本存在独立的静态阻断，不能据此认定三平台兼容。

**环境变量与密钥边界**：未发现 `.env*` 文件，也未发现通过 `VITE_*` 向 Renderer 注入密钥。`NODE_ENV`/`VITE_DEV_SERVER_URL` 用于开发页面地址（[runtime.ts](file:///e:/music%20player/electron-v2/src/main/runtime.ts#L80-L103)），`QYMP_E2E_USER_DATA_DIR` 用于 E2E 数据隔离，`MUSIC_PLAYER_ENABLE_AUTO_UPDATE`/`MUSIC_PLAYER_UPDATE_FEED_URL` 控制休眠更新链（[index.ts](file:///e:/music%20player/electron-v2/src/main/index.ts#L69-L89)），`CSC_*`/`WIN_CSC_*` 用于签名。主要密钥问题是 AUD-005 的源码硬编码口令，而不是环境变量批量泄漏。

### 2.3 核心依赖与数据流

```mermaid
flowchart LR
    UI[主窗口 React UI] --> Stores[Zustand Stores]
    Mini[迷你窗口] --> Bridge
    Desktop[桌面背景窗口] --> DesktopAudio[本窗口 AudioService]
    Stores --> Services[Audio / Library / Backup / Governance]
    Services --> Bridge[Preload contextBridge]
    Bridge --> IPC[Main IPC Handlers]
    IPC --> Auth[Path Authorization]
    Auth --> FS[(授权文件系统)]
    IPC --> Watcher[Chokidar Watcher]
    Watcher --> Stores
    Stores --> Dexie[(IndexedDB / Dexie)]
    Stores --> Local[(localStorage)]
    Plugins[PluginManager / Sandbox] --> Stores
    MainAudio[主窗口 AudioService] --> Bridge
    DesktopAudio -. 未同步主窗口 Analyser 数据 .-> MainAudio
```

Main 是唯一承担文件系统、窗口和协议特权的进程，没有独立网络后端。Preload 向主窗口、迷你窗口和桌面背景暴露同一套完整 API，因此 IPC 自身必须实施授权与发送者边界，不能只依赖 UI 是否有入口。

## 3. 发现总表

| ID | 等级 | 领域 | 问题 |
|---|---|---|---|
| AUD-001 | High | IPC/安全 | 任意 Renderer 可自行授权任意目录，路径白名单边界可扩大 |
| AUD-002 | High | 数据完整性 | 暂态 `stat` 故障被当成文件不存在，启动清理可能误删曲库元数据 |
| AUD-003 | Medium | Windows/安全 | 品牌名未过滤路径分隔符，可越界写入快捷方式路径 |
| AUD-004 | Low | 更新配置 | 更新签名校验被配置为关闭；当前无完整更新调用链，属休眠风险 |
| AUD-005 | Medium | 签名/密钥 | 签名脚本硬编码证书口令，且重打包签名链不完整 |
| AUD-006 | Medium | 性能/资源 | 512 MiB 整文件读取和 Blob 转换可造成多份大内存驻留 |
| AUD-007 | Medium | 文件监听 | 超出 `maxBatch` 的文件事件被永久丢弃 |
| AUD-008 | Medium | 扫描/异常 | 目录扫描吞掉 `readdir` 错误，空目录与扫描失败不可区分 |
| AUD-009 | Medium | 插件 | 实际加载链不检测循环依赖，已有检环函数未接入 |
| AUD-010 | Medium | 备份恢复 | “全量”备份遗漏插件统计/续播，部分设置导入后不即时恢复 |
| AUD-011 | Medium | 导入安全 | 备份导入只做浅层检查，缺少字段级 schema 和事务边界 |
| AUD-012 | High | 桌面背景 | 独立桌面窗口读取自己的空 AudioService，无法显示主播放器真实频谱 |
| AUD-013 | Medium | 桌面窗口 | 未配置 OS 级点击穿透和禁焦，CSS 不能替代窗口管理器能力 |
| AUD-014 | Low | 渲染性能 | 暂停时背景仍以约 30 fps 绘制；已有离屏与 reduced-motion 缓解 |
| AUD-015 | Medium | 编辑器 | Ctrl/Cmd+Enter 闭包缺发行字段依赖，可能保存旧值 |
| AUD-016 | High | 构建 | 三次生产构建两次在 HTML inline proxy 处失败、一次成功，构建不可重复 |
| AUD-017 | High | CI/发布 | CI 直接打包但未先生成 `dist`，干净构建缺主入口 |
| AUD-018 | High | 跨平台 | `build:mac/linux` 最终始终使用 Windows 包和 `--win` |
| AUD-019 | Medium | macOS 构建 | 显式引用的 1024×1024 图标不存在，生成脚本也不产出该资源 |
| AUD-020 | Medium | 依赖安装 | 6 个平台 ffmpeg 包的 `allowBuilds` 仍为占位字符串 |
| AUD-021 | Medium | 测试基线 | 基线脚本不清理旧结果且不检查 Vitest 退出码，可能条件性假绿 |
| AUD-022 | High | 运行时依赖 | Electron 44.7.0 命中证书校验缓解公告，至少需 44.9.1 |
| AUD-023 | Medium | 开发供应链 | 全依赖审计 58 项，关键漏洞位于 Vite、cross-spawn、tar、happy-dom 等 |
| AUD-024 | Medium | 回归门禁 | 2 项稳定单测失败；E2E 另有 5 failed / 3 flaky / 1 skipped / 3 did not run |
| AUD-025 | Medium | 歌词 | 无 LRC 的正常歌曲进入错误文案而非约定的“暂无歌词”空态 |
| AUD-026 | Medium | 实时性能 | 默认文件新增链路实测 P95=195ms，未达到自定义 P95≤100ms 预算 |
| AUD-027 | Medium | 播放性能 | 暂停按钮端到端响应两次为 351/386ms，超过 200ms 测试预算 |

## 4. 详细发现与整改建议

### AUD-001 — High — Renderer 可自行扩大目录授权根

- **位置**：[ipc.ts](file:///e:/music%20player/electron-v2/src/main/ipc.ts#L162-L168)、[index.ts](file:///e:/music%20player/electron-v2/src/preload/index.ts#L96-L100)、[path-auth.ts](file:///e:/music%20player/electron-v2/src/main/path-auth.ts#L87-L130)
- **证据**：`fs:authorize-directory` 对任意非空字符串直接调用 `authorizeDir`，未校验 sender/frame/origin，也不要求路径来自刚完成的主进程系统目录选择框。Preload 将能力暴露给所有共用它的窗口。
- **影响**：若任一 Renderer 被注入或控制，可先授权目标目录，再调用读取/歌词写入等 IPC 扩大文件访问范围。`contextIsolation` 和 `sandbox` 不能替代主进程授权。
- **建议**：目录授权仅在 Main 的 `dialog.showOpenDialog` 返回后执行；移除 Renderer 任意路径授权接口，或改为一次性、绑定 sender 与对话框会话的授权令牌。为不同窗口暴露最小 API 面。

### AUD-002 — High — 暂态 I/O 故障可能永久删除曲库元数据

- **位置**：[ipc.ts](file:///e:/music%20player/electron-v2/src/main/ipc.ts#L297-L312)、[libraryStore.ts](file:///e:/music%20player/electron-v2/src/renderer/stores/libraryStore.ts#L519-L556)、[useAppBootstrap.ts](file:///e:/music%20player/electron-v2/src/renderer/hooks/useAppBootstrap.ts#L67-L76)
- **证据**：所有 `stat` 异常和越权都被映射为 `exists:false`；启动清理把 `exists !== true` 的条目从 Dexie 和内存删除。版本快照只能避免并发覆盖，不能纠正错误分类。
- **影响**：权限临时变化、网络盘断连、暂时性 I/O 错误可能被解释为文件删除，造成曲库记录和用户编辑元数据永久丢失；不会直接删除原音频文件。
- **建议**：仅将明确 `ENOENT`/`ENOTDIR` 视为缺失；`EACCES`、`EPERM`、`EIO`、网络错误和未知错误标为 `unknown` 并跳过删除。批量异常率过高时中止清理并提示，补充故障注入测试。

### AUD-003 — Medium — 品牌名可形成快捷方式路径穿越

- **位置**：[branding.ts](file:///e:/music%20player/electron-v2/src/main/branding.ts#L92-L135)、[branding.ts](file:///e:/music%20player/electron-v2/src/main/branding.ts#L202-L213)
- **证据**：品牌名仅 trim 和限制 60 字符，随后直接用于 `join(dir, `${appName}.lnk`)`，未拒绝路径分隔符、点段和平台保留字符。
- **影响**：Windows 下可在预期桌面/开始菜单目录之外创建或替换 `.lnk`。快捷方式目标仍固定为本应用，不能据此声称可写任意可执行内容。
- **建议**：将显示名称与文件名分离；文件名拒绝 `/\\`、NUL、`.`、`..` 及 Windows 保留名，并在拼接后做 `resolve` 包含性检查。优先使用固定安全标识作为文件名。

### AUD-004 — Low — 更新签名校验的休眠配置风险

- **位置**：[package.json](file:///e:/music%20player/electron-v2/package.json#L119-L129)、[index.ts](file:///e:/music%20player/electron-v2/src/main/index.ts#L79-L89)、[build-electron.cjs](file:///e:/music%20player/electron-v2/scripts/build-electron.cjs#L183-L188)
- **证据**：包配置存在 `verifyUpdateCodeSignature:false`；自动更新仅在显式环境变量满足时设置 feed，当前源码没有 `checkForUpdates`、`downloadUpdate` 或 `quitAndInstall` 调用。存在签名凭据时构建脚本会覆盖为 `true`。
- **影响**：当前没有可达的完整下载安装链，不能按活跃远程更新漏洞认定；但若后续接通更新，此默认配置会削弱发布者身份验证。
- **建议**：在真正启用更新前删除 `false` 配置并默认强制签名验证；更新 feed 固定 HTTPS，明确区分未签名内部构建与正式分发构建。

### AUD-005 — Medium — 签名脚本含硬编码口令且不形成完整签名链

- **位置**：[sign-build.cjs](file:///e:/music%20player/electron-v2/scripts/sign-build.cjs#L29-L35)、[sign-build.cjs](file:///e:/music%20player/electron-v2/scripts/sign-build.cjs#L71-L99)、[.gitignore](file:///e:/music%20player/electron-v2/.gitignore#L13-L17)
- **证据**：受版本控制的脚本包含固定 PFX 口令并传给 `signtool`；本地 `.secrets` 证书被 `.gitignore` 排除且未被 Git 跟踪。检测到 NSIS 中间产物后，重打包显式设置 `win.signExecutable=false`。
- **影响**：仓库读取者同时获得证书使用口令；手工流程可能产出未完整签名的安装器/卸载器。该脚本未被 package scripts 或 CI 调用，降低了默认暴露面。
- **建议**：已在版本控制中出现的口令应按已暴露处理并轮换，仅删除当前文本不能清除 Git 历史。改用 `CSC_LINK`、`CSC_KEY_PASSWORD` 或 CI secret；若对应 PFX 用于正式发布或曾离开受控环境，同时轮换证书。统一由 electron-builder/CI 签名所有目标产物，并用 `signtool verify /pa` 验证安装器和卸载器。

### AUD-006 — Medium — 大文件音频存在多份内存拷贝与并发峰值

- **位置**：[ipc.ts](file:///e:/music%20player/electron-v2/src/main/ipc.ts#L336-L358)、[AudioService.ts](file:///e:/music%20player/electron-v2/src/renderer/services/AudioService.ts#L377-L395)
- **证据**：512 MiB 以内文件由 Main 整读为 Buffer，再复制 ArrayBuffer，经 IPC 后 Renderer 又构造 Blob/object URL。加载令牌会丢弃过期结果，但不会取消已开始的底层读取。
- **影响**：大型文件或快速连续切歌时，多份 Buffer、ArrayBuffer、IPC 数据和 Blob 可同时驻留，引发 UI 卡顿或进程内存耗尽。512 MiB 上限和旧 URL 回收是已有缓解。
- **建议**：优先通过受控自定义协议流式读取；保留 ArrayBuffer 路径时实施小文件阈值、单飞/取消机制、并发上限和全局字节预算，并做快速切歌压力测试。

### AUD-007 — Medium — 文件事件超过批次上限后永久丢失

- **位置**：[fs-watcher.ts](file:///e:/music%20player/electron-v2/src/main/fs-watcher.ts#L122-L139)
- **证据**：发送前先清空全部 pending 状态，随后对 added/removed/changed 分别 `slice(0, maxBatch)`；被截断部分不会留到下批，也无溢出告警。
- **影响**：突发新增、删除或修改超过阈值时，Renderer 与磁盘状态可能持续不一致，直到后续扫描或重启校准。
- **建议**：只移除已发送事件，剩余事件保留到后续批次；记录 overflow 指标，并在持续溢出时触发一次受控全量校准。补充超过 `maxBatch` 的确定性测试。

### AUD-008 — Medium — 扫描错误被静默转换为空/部分结果

- **位置**：[ipc.ts](file:///e:/music%20player/electron-v2/src/main/ipc.ts#L256-L290)、[libraryStore.ts](file:///e:/music%20player/electron-v2/src/renderer/stores/libraryStore.ts#L559-L567)
- **证据**：每次 `readdir` 失败都 `continue`，不返回失败路径或计数；Renderer 对空数组直接正常结束。
- **影响**：用户无法区分真正空目录、权限拒绝、授权丢失和网络盘断连；部分目录失败时扫描结果也会看似成功。
- **建议**：返回 `{ files, errors, complete }`，至少区分根目录失败和部分子目录失败；UI 明示部分完成并允许重试，禁止将失败结果作为全量清理依据。

### AUD-009 — Medium — 插件循环依赖可使加载相互等待

- **位置**：[PluginManager.ts](file:///e:/music%20player/electron-v2/src/renderer/plugins/PluginManager.ts#L104-L124)、[PluginManager.ts](file:///e:/music%20player/electron-v2/src/renderer/plugins/PluginManager.ts#L349-L390)、[manifest.ts](file:///e:/music%20player/electron-v2/src/renderer/plugins/manifest.ts#L59-L91)
- **证据**：`load` 在依赖完成前不设置完成状态，管理器自己的遍历只有 `visited`，没有 `visiting`/环错误；已有 `resolveDependencies` 检环函数未被调用。
- **影响**：注册 A↔B 插件后会相互 `await load`，功能无法完成初始化。当前三个内置插件没有依赖，默认启动不触发。
- **建议**：统一复用清单层的拓扑排序与版本检查，在写状态或执行 `onLoad` 前拒绝循环依赖；加入循环、缺失、版本不兼容测试。

### AUD-010 — Medium — 备份范围与运行时恢复不完整

- **位置**：[backup.ts](file:///e:/music%20player/electron-v2/src/renderer/types/backup.ts#L20-L27)、[sandbox.ts](file:///e:/music%20player/electron-v2/src/renderer/plugins/sandbox.ts#L13-L29)、[DataBackup.ts](file:///e:/music%20player/electron-v2/src/renderer/services/DataBackup.ts#L267-L288)
- **证据**：备份仅枚举五个固定 Zustand 键，未覆盖 `plugin:stats.*`、`plugin:resume.*`；设置恢复遗漏 `desktopBackgroundEnabled` 和 `baseFontSize` 的内存 store 更新。
- **影响**：播放统计和断点续播不会进入“全量”备份；两个设置虽可能存在于导出 JSON，但导入后的当次运行状态与存储不一致，刷新后才可能恢复。
- **建议**：建立可版本化的备份 manifest，显式纳入插件数据并允许插件注册导出/导入器；集中定义设置字段映射，导入后统一 rehydrate 并验证 UI 与存储一致。

### AUD-011 — Medium — 外部备份缺少字段级 schema 与事务性

- **位置**：[DataBackup.ts](file:///e:/music%20player/electron-v2/src/renderer/services/DataBackup.ts#L110-L131)、[DataBackup.ts](file:///e:/music%20player/electron-v2/src/renderer/services/DataBackup.ts#L185-L243)、[DataBackup.ts](file:///e:/music%20player/electron-v2/src/renderer/services/DataBackup.ts#L265-L327)
- **证据**：导入只验证顶层数组/对象和少量标记，随后以类型断言写入 Dexie、localStorage 和内存 store；没有逐字段验证 Song、Playlist 和设置。
- **影响**：结构错误或恶意超长字段可进入持久层，导致数据完整性问题或运行时异常。现有 try/catch 不能替代导入前验证，也可能留下部分已应用状态。
- **建议**：使用版本化运行时 schema 验证全部外部输入，限制字符串/数组长度；先验证和规范化，再通过事务/暂存快照一次性提交，失败时完整回滚。

### AUD-012 — High — 桌面背景无法显示主播放器真实频谱

- **位置**：[DesktopBackgroundApp.tsx](file:///e:/music%20player/electron-v2/src/renderer/components/DesktopBackgroundApp.tsx#L26-L32)、[SpectrumVisualizer.tsx](file:///e:/music%20player/electron-v2/src/renderer/components/views/SpectrumVisualizer.tsx#L52-L56)、[App.tsx](file:///e:/music%20player/electron-v2/src/renderer/App.tsx#L199-L218)
- **证据**：桌面窗口只接收歌曲标题；频谱组件读取当前窗口自己的 AudioService。主窗口广播没有时间以外的频域帧或 Analyser 数据，独立 BrowserWindow 也不共享 JavaScript 单例。
- **影响**：桌面背景只能绘制空缓冲的待机律动，而非主播放器真实频谱，核心功能表现与“音频频谱背景”语义不符。
- **建议**：由主窗口按节流后的帧率广播频谱快照，桌面窗口显式接收并渲染；或把分析节点放在可共享的音频所有者侧。无数据时明确显示装饰模式，补充双窗口 E2E。

### AUD-013 — Medium — 桌面窗口缺少 OS 级点击穿透与禁焦保证

- **位置**：[windows.ts](file:///e:/music%20player/electron-v2/src/main/windows.ts#L235-L307)、[DesktopBackgroundApp.tsx](file:///e:/music%20player/electron-v2/src/renderer/components/DesktopBackgroundApp.tsx#L53-L72)
- **证据**：窗口未设置 `setIgnoreMouseEvents`，也未设置 `focusable:false`；DOM `pointerEvents:none` 只影响网页内部命中测试。`alwaysOnTop:false` 不等价于置于桌面图标之下。
- **影响**：启用可选桌面背景后，可能拦截桌面交互或获得焦点。具体透明区域、焦点和层级行为依 Windows/macOS/Linux 窗口管理器而异，本次未做跨平台运行时断言。
- **建议**：按目标平台实现点击穿透、禁焦和桌面层级策略；交互区域需要时采用受控 forward 命中测试。三平台分别验证图标点击、拖选、任务切换和全屏应用行为。

### AUD-014 — Low — 暂停时仍持续绘制背景动画

- **位置**：[SpectrumVisualizer.tsx](file:///e:/music%20player/electron-v2/src/renderer/components/views/SpectrumVisualizer.tsx#L98-L175)、[Shell.tsx](file:///e:/music%20player/electron-v2/src/renderer/components/layout/Shell.tsx#L35-L44)
- **证据**：rAF 循环有约 33 ms 节流、IntersectionObserver 和 reduced-motion 控制，但不按 `isPlaying` 或 `document.visibilityState` 停帧；默认背景常驻。
- **影响**：可见且暂停时仍约 30 fps 绘制待机动画，增加不必要的 CPU/GPU 与能耗。后台页面通常还会被 Chromium/Electron 节流，因此定为低优先级优化。
- **建议**：提供“暂停时静止/降帧”设置；无信号时降到数 fps 或静态帧，隐藏页面明确取消 rAF，同时保留用户主动选择待机动画的能力。

### AUD-015 — Medium — 键盘保存使用陈旧发行字段闭包

- **位置**：[SongDetailPanel.tsx](file:///e:/music%20player/electron-v2/src/renderer/components/views/SongDetailPanel.tsx#L470-L512)
- **证据**：`handleSave` 读取 `releaseDate`、`releaseCompany`、`platforms`，键盘 effect 的依赖数组却没有这些字段或稳定的 `handleSave`。
- **影响**：只修改发行信息后按 Ctrl/Cmd+Enter，可能保存旧值；鼠标点击保存使用最新 render 的函数，不受此特定问题影响。
- **建议**：用完整依赖的 `useCallback` 包装保存函数并加入 effect 依赖，或把表单归并到 reducer/稳定 ref；补充“仅改发行字段后快捷键保存”测试。

### AUD-016 — High — 三次生产构建两次以同一错误失败

- **位置**：[desktop-background.html](file:///e:/music%20player/electron-v2/src/renderer/desktop-background.html#L6-L16)、[vite.config.ts](file:///e:/music%20player/electron-v2/vite.config.ts#L87-L99)
- **证据**：首次 `pnpm exec vite build` 和最后无并发复测均退出码 1，Renderer 在该 HTML 第 10 行对应的 `html-inline-proxy` 处理处报 `No matching HTML proxy module found`。中间一次由 E2E globalSetup 发起的构建成功，生成完整三入口产物，并通过当时的 `verify-dist` 与 `verify:version`。
- **影响**：同一工作树三次构建两次失败、一次成功，发布产物不可重复；失败当次无法生成完整 Renderer。第二次成功不能抵消前后两次同错失败，旧 `dist` 验收也不能证明最后一次构建成功。
- **建议**：结合 Vite HTML proxy 的注册/加载时序定位非确定性来源，并在干净环境重复验证。可将内联样式移至显式 CSS 文件作为排查方案，但未经红绿复测不得写成已验证修复。为全部三个 HTML 入口加入生产构建 smoke test，并禁用残留产物冒充本次成功。

### AUD-017 — High — CI 打包矩阵缺少产物生成步骤

- **位置**：[ci.yml](file:///e:/music%20player/electron-v2/.github/workflows/ci.yml#L79-L99)、[package.json](file:///e:/music%20player/electron-v2/package.json#L2-L15)、[package.json](file:///e:/music%20player/electron-v2/package.json#L78-L85)
- **证据**：CI 安装依赖后直接执行 `npx electron-builder`，此前没有 `vite build`/`pnpm build` 或产物传递；`dist` 被忽略，应用主入口和打包 files 均依赖它。
- **影响**：AUD-016 的最终复测结果不影响本项独立成立；若打包前仍不生成或传递 `dist`，干净 CI 的三个打包任务仍会缺少入口或有效产物。
- **建议**：verify 成功后运行完整构建并上传不可变 artifact，打包任务下载同一 artifact；或至少在打包前显式执行构建。加入 `verify-dist`/入口存在性检查作为硬门禁。

### AUD-018 — High — 跨平台构建脚本始终构建 Windows

- **位置**：[package.json](file:///e:/music%20player/electron-v2/package.json#L12-L17)、[build-electron.cjs](file:///e:/music%20player/electron-v2/scripts/build-electron.cjs#L28-L54)、[build-electron.cjs](file:///e:/music%20player/electron-v2/scripts/build-electron.cjs#L130-L137)、[build-electron.cjs](file:///e:/music%20player/electron-v2/scripts/build-electron.cjs#L193-L198)
- **证据**：脚本只查找 Windows x64 Electron zip，缺少即退出；目标处理仅识别 portable/dir，最终命令始终 `electron-builder --win`。
- **影响**：公开的 `build:mac`、`build:linux` 名不符实，无法通过该脚本产生所声明目标。另一条直连 `electron:build:mac/linux` 不受此特定脚本错误影响；其中 macOS 仍需处理 AUD-019 图标问题，Linux 不受该 `mac.icon` 配置影响。
- **建议**：按目标映射 electronDist、缓存和 builder 参数，非法目标立即失败；三平台 CI 分别执行公开命令并校验产物格式，避免只检查进程退出码。

### AUD-019 — Medium — macOS 图标资源缺失

- **位置**：[package.json](file:///e:/music%20player/electron-v2/package.json#L94-L105)、[generate-icons.cjs](file:///e:/music%20player/electron-v2/scripts/generate-icons.cjs#L145-L160)
- **证据**：`mac.icon` 指向不存在的 `assets/build/icon-1024x1024.png`；图标生成脚本最大仅生成 512×512。
- **影响**：macOS 打包可能因显式资源缺失失败或回退默认图标。Windows/Linux 不使用此 mac 配置项。
- **建议**：生成并验证 1024×1024 源图标，或改为 electron-builder 支持且实际存在的图标资源；将资源存在性检查纳入 macOS 构建前置。

### AUD-020 — Medium — 跨平台依赖构建许可仍有未决占位

- **位置**：[pnpm-workspace.yaml](file:///e:/music%20player/electron-v2/pnpm-workspace.yaml#L17-L28)
- **证据**：6 个 Darwin/Linux ffmpeg 包的 `allowBuilds` 仍是说明性占位字符串而非布尔值；Windows 包未走相同平台路径。
- **影响**：pnpm 11 严格依赖构建下，相关平台安装可能拒绝构建，或跳过后留下不可执行二进制。本次未在 macOS/Linux 实测，属于条件性风险。
- **建议**：逐项审计后明确 `true/false`，对必须执行的安装脚本做平台验证；在干净 macOS/Linux CI 使用 frozen lockfile 安装并检查 ffmpeg 可执行权限。

### AUD-021 — Medium — 测试基线可能使用陈旧结果假绿

- **位置**：[run-test-baseline.cjs](file:///e:/music%20player/electron-v2/scripts/run-test-baseline.cjs#L19-L36)、[check-test-baseline.cjs](file:///e:/music%20player/electron-v2/scripts/check-test-baseline.cjs#L26-L40)
- **证据**：运行前不删除 `vitest-results.json`，只检查 `run.error`，不检查 `run.status/signal` 或结果文件是否本次生成。
- **影响**：Vitest 崩溃、被终止或未写新 JSON 而旧文件存在时，旧的全通过结果可被当作本次结果。CI 当前直接运行 `pnpm test`，影响主要限于 baseline 辅助门禁。
- **建议**：运行前删除旧结果，检查子进程退出状态和结果文件 freshness；无法产出可信新结果时直接退出 2，不得进入基线比较。

### AUD-022 — High — 分发的 Electron 运行时命中安全公告

- **位置**：[package.json](file:///e:/music%20player/electron-v2/package.json#L46-L71)、[pnpm-lock.yaml](file:///e:/music%20player/electron-v2/pnpm-lock.yaml#L60-L70)
- **证据**：锁文件和安装版本均为 Electron 44.7.0，命中 `GHSA-jr5w-w6x2-84p9`（受陷 eMudhra 中间证书缓解），修复版本为 `>=44.9.1`。
- **影响**：Electron 虽列在 devDependencies，却会作为二进制进入分发应用；`pnpm audit --prod` 为 0 不能证明终端用户没有运行时暴露。利用仍需要相关证书与网络攻击前提，不等同于任意网页直接 RCE。
- **建议**：升级到同主线已修复版本（至少 44.9.1），同步 Electron 缓存/手工签名脚本版本，重新生成锁文件并执行构建、签名验证和完整 E2E。

### AUD-023 — Medium — 开发、构建和测试供应链存在 58 项审计记录

- **位置**：[package.json](file:///e:/music%20player/electron-v2/package.json#L46-L71)、[cross-spawn](file:///e:/music%20player/electron-v2/pnpm-lock.yaml#L1310-L1312)、[happy-dom](file:///e:/music%20player/electron-v2/pnpm-lock.yaml#L1674-L1676)、[tar](file:///e:/music%20player/electron-v2/pnpm-lock.yaml#L2373-L2375)、[Vite](file:///e:/music%20player/electron-v2/pnpm-lock.yaml#L2504-L2506)
- **证据**：`pnpm audit` 返回 58 项：2 critical、36 high、18 moderate、2 low；`pnpm audit --prod` 为 0。重点项目如下。
- **影响边界**：这些主要是开发、安装、构建或测试依赖，不能与 Electron 分发运行时等同。Vite 默认未配置对外 `host`；cross-spawn/tar 的利用分别需要不可信参数或恶意归档等条件；happy-dom 仅用于测试。

| 依赖 | 当前版本/公告示例 | 项目边界与定级 |
|---|---|---|
| Vite | 6.4.4，`GHSA-p4f5-76q4-ffq7`，`>=6.4.6` 修复 | 严重上游公告，但默认 dev server 未对网络暴露；项目综合 Medium |
| cross-spawn | 7.0.6，Windows 命令/参数注入公告 | 开发/构建传递依赖，需不可信参数条件 |
| tar | 7.5.22，多项解包、链接逃逸与资源处理公告 | 安装/构建链，处理不可信归档时风险升高 |
| happy-dom | 20.14.6，多项主机代码执行/SSRF 公告 | 测试环境；解析攻击者控制内容时风险升高 |

- **建议**：先升级 Electron，再分别升级 Vite 至至少 6.4.6、cross-spawn 至已修复版本，并通过锁文件更新 tar、happy-dom、undici、ws、Zod 等；逐项核对兼容性和完整测试。不要把 prod audit 为 0 写成“整个项目无漏洞”。

### AUD-024 — Medium — 单元与 Electron 回归门禁均未通过

- **位置**：[settingsStore.test.ts](file:///e:/music%20player/electron-v2/tests/unit/settingsStore.test.ts#L120-L150)、[themeTokens.test.ts](file:///e:/music%20player/electron-v2/tests/unit/themeTokens.test.ts#L110-L130)、[SpectrumImmersiveOverlay.tsx](file:///e:/music%20player/electron-v2/src/renderer/components/SpectrumImmersiveOverlay.tsx#L108-L120)
- **单元测试证据**：首轮为 60 个文件中 58 通过、2 失败，661 项中 659 通过、2 失败；失败为 `desktopBackgroundEnabled` 持久化字段预期和沉浸式组件主题 token 守护。并发 coverage 同样完整运行 60 个文件、661 项测试，另有 100 ms 实时链路和 2000 ms 去重两个高负载时序失败；它们在首轮未并发运行中通过，因此不增加稳定功能回归计数。
- **Electron E2E 证据**：最终 **54 passed、5 failed、3 flaky、1 skipped、3 did not run**，退出码 1。失败分类如下，不能把五个红色用例全部当成生产功能缺陷。

| 失败用例 | 已证实的问题 | 审核定性 |
|---|---|---|
| 封面 PNG→BMP | [cover-upload.spec.ts](file:///e:/music%20player/electron-v2/tests/e2e/electron/cover-upload.spec.ts#L96-L108) 只等待旧图片仍满足 `naturalWidth>0`，未等待异步保存和 src/目录变更；[SongDetailPanel.tsx](file:///e:/music%20player/electron-v2/src/renderer/components/views/SongDetailPanel.tsx#L55-L81) 的保存是异步，[ipc.ts](file:///e:/music%20player/electron-v2/src/main/ipc.ts#L388-L425) 已有先写新再删旧逻辑 | 测试同步竞态；当前证据不足以认定封面清理生产逻辑失效 |
| 默认实时新增延迟 | P95=195ms，超过 100ms | 独立记录为 AUD-026 |
| 迷你封面展开 | 测试仍等待已从 [PlayerView.tsx](file:///e:/music%20player/electron-v2/src/renderer/components/views/PlayerView.tsx#L1-L10) 移除的专用“频谱可视化”canvas；真实导航与展开逻辑位于 [useAppEventListeners.ts](file:///e:/music%20player/electron-v2/src/renderer/hooks/useAppEventListeners.ts#L116-L124) | 测试 oracle 过期；后续断言未执行，修正后仍需排除间歇性导航问题 |
| 暂停响应延迟 | 两次 351/386ms，超过 200ms | 独立记录为 AUD-027 |
| 无歌词占位 | 两次未出现“暂无歌词” | 独立记录为 AUD-025 |

- **额外可靠性缺口**：播放启动、快速暂停/播放、频谱渲染 3 项首次失败但重试通过，记为 flaky 而非稳定失败；win-unpacked 用例因无对应产物跳过；数据实时串行套件首测失败后 3 项 did not run，这些都不能计为通过。
- **影响**：CI `verify` 会被稳定单测失败阻断，完整 Electron 套件也未形成可信发布证据。测试自身的竞态和过期定位器还会掩盖真实回归。
- **建议**：先修复稳定单测；封面测试等待 BMP src 和文件系统最终状态，迷你测试改为当前 PlayerView 的可观察契约并独立复测导航/展开/播放连续性。随后在禁用重试作为通过掩护的模式下串行执行全套，did not run 必须单独补跑。

### AUD-025 — Medium — 无 LRC 歌曲进入错误态而非约定空态

- **位置**：[LyricsView.tsx](file:///e:/music%20player/electron-v2/src/renderer/components/views/LyricsView.tsx#L204-L261)、[LyricsView.tsx](file:///e:/music%20player/electron-v2/src/renderer/components/views/LyricsView.tsx#L395-L410)、[inferLyricPath.ts](file:///e:/music%20player/electron-v2/src/renderer/utils/inferLyricPath.ts#L20-L48)、[LyricCache.ts](file:///e:/music%20player/electron-v2/src/renderer/services/LyricCache.ts#L54-L69)
- **证据**：受支持音频总会推断出同名 `.lrc` 路径；文件不存在或读取返回空时，歌词视图设置 `error`，而 `error` 分支优先于 `lines.length===0` 的“暂无歌词”。E2E 从有歌词歌曲切到无 LRC 歌曲后，两次等待“暂无歌词”均超时。
- **影响**：正常的纯音乐/无歌词文件场景被展示为“未找到歌词文件”或“歌词文件为空或无法读取”，不符合测试声明的空态契约；没有证据表明它影响播放或造成数据损坏。
- **建议**：切歌时先清空旧 lines/error；让 IPC/读取结果区分 `ENOENT` 与真实读取异常，明确不存在时进入空态，真实异常才进入错误态。只修 `path` 为空分支不能解决本次问题，因为受支持音频总会得到推断路径。

### AUD-026 — Medium — 默认实时新增链路未达到自身 P95 预算

- **位置**：[realtime-config.ts](file:///e:/music%20player/electron-v2/src/main/realtime-config.ts#L7-L23)、[data-realtime.spec.ts](file:///e:/music%20player/electron-v2/tests/e2e/electron/data-realtime.spec.ts#L113-L135)
- **证据**：默认 stability=40ms、debounce=40ms，注释声明端到端 100ms 预算；本次 12 个样本为 P50=128ms、P95=195ms、max=195ms，P95 断言失败，max≤250ms 的次要断言仍通过。重试发生在 Electron fixture setup 超时，不是第二组业务延迟样本。
- **影响**：当前 Windows 环境下，从 Main 记录事件到 Renderer 应用变更的 P95 未达到既定 SLA；不能据此声称所有平台必超或实时监控整体失效。首个串行用例失败还使后续 3 项未验证。
- **建议**：分解 awaitWriteFinish、debounce、IPC 和 store 提交耗时，定位超出预算的阶段后再优化；不得仅提高阈值掩盖。补跑被跳过的配置、手动清理和回滚用例。

### AUD-027 — Medium — 暂停按钮端到端响应超过 200ms 预算

- **位置**：[player-control.spec.ts](file:///e:/music%20player/electron-v2/tests/e2e/electron/player-control.spec.ts#L53-L71)、[audioStore.ts](file:///e:/music%20player/electron-v2/src/renderer/stores/audioStore.ts#L183-L188)、[AudioService.ts](file:///e:/music%20player/electron-v2/src/renderer/services/AudioService.ts#L557-L561)
- **证据**：两次暂停测量分别为 351ms 和 386ms，均超过 200ms；断言在第一次暂停处停止，不能把第二个数值写成恢复播放耗时。Store 和 AudioService 的 pause 调用本身是同步代码。
- **影响**：本次环境下，从自动化点击到目标按钮可见的用户可观察链路未达到测试预算。计时包含 Playwright actionability、CDP/进程调度、React 提交和可见性等待，不能等同于音频内核或声音暂停延迟。
- **建议**：在按钮事件、store、AudioService 和 React 提交处分段计时，区分测试驱动与生产渲染开销，再决定优化或调整有依据的预算；保留端到端体验指标作为独立观测。

## 5. 验证结果与覆盖边界

| 检查 | 结果 | 说明 |
|---|---|---|
| `pnpm run type-check` | 通过 | 退出码 0 |
| `pnpm run lint` | 通过但有警告 | 0 error / 9 warning；含 4 个 Hooks 警告和 console 警告 |
| `git diff --check` | 通过 | 无空白错误；仅有 Git 的 LF→CRLF 提示 |
| `pnpm verify:library-integrity` | 通过 | clean/dirty fixture 均符合预期 |
| `pnpm exec vite build`（首次） | **失败** | Renderer 在 desktop-background HTML inline proxy 处失败，退出码 1；仅为首次结果 |
| E2E globalSetup 的 Vite build（第二次） | 通过 | 三入口 Renderer、Main、Preload 均生成，随后进入 Electron 用例 |
| `pnpm exec vite build`（第三次、无并发复测） | **失败** | 与首次相同的 desktop-background HTML inline proxy 错误，退出码 1 |
| `pnpm test -- --reporter=dot`（首轮） | **失败** | 58/60 文件通过；659/661 测试通过 |
| `pnpm exec vitest run --coverage --reporter=dot`（与 E2E 构建并发） | **完成，4 项失败** | 60 文件、661 测试；2 项为原 settings/theme，另 2 项为高负载时序基准，待无并发复测 |
| `pnpm test:e2e` | **失败** | 66 项：54 passed / 5 failed / 3 flaky / 1 skipped / 3 did not run，退出码 1 |
| `pnpm audit --prod` | 通过 | 未发现生产 npm 依赖公告，但不含随包分发的 Electron 二进制风险 |
| `pnpm audit` | **失败** | 58 项：2 critical / 36 high / 18 moderate / 2 low |
| `node scripts/verify-dist.cjs` | 通过但仅限第二次产物 | 第二次成功构建后复验通过；第三次又失败，不能用残留 `dist` 的静态通过抵消最新构建失败 |
| `node scripts/verify-version.cjs` | 通过 | 第二次构建产物内嵌版本与 package.json 的 `2.1.0-alpha` 一致 |

### 验证限制

- 本次在 Windows 环境执行；未在 macOS/Linux 实际打包或运行。
- 桌面窗口点击穿透和层级仅确认缺少代码防护，具体窗口管理器行为需要运行时验证。
- Electron E2E 已完整结束但未通过：54 passed、5 failed、3 flaky、1 skipped、3 did not run；重试通过、跳过和未运行均不计为稳定通过。
- 未运行独立的 Web E2E 套件，也未执行 electron-builder 完整出包后的安装/卸载测试；本次运行时验证优先使用真实 Electron 开发产物。
- 未做外部渗透测试、恶意文件实测、内存压力实测或真实更新服务器测试。
- 首轮旧 `dist` 的 `verify-dist` 结果未计为当前源码构建通过；第二次成功构建后的新产物已单独复验通过。

### 5.1 关键边界测试缺口

| 链路 | 已有覆盖 | 仍缺少的判别性测试 |
|---|---|---|
| 目录授权 | [ipcMainHandlers.test.ts](file:///e:/music%20player/electron-v2/tests/unit/ipcMainHandlers.test.ts#L321-L329) 覆盖合法字符串和非字符串 | 非主窗口/不可信 sender 直接授权、授权与系统对话框会话绑定 |
| 启动失效清理 | [libraryStore.test.ts](file:///e:/music%20player/electron-v2/tests/unit/libraryStore.test.ts#L573-L680) 覆盖正常缺失和刷新链路 | `EACCES`、`EPERM`、`EIO`、网络盘断连不得删除；治理模块的 stat-unavailable 测试不能替代启动路径 |
| 文件事件批处理 | [realtimeConfig.test.ts](file:///e:/music%20player/electron-v2/tests/unit/realtimeConfig.test.ts#L27-L36) 覆盖配置夹紧 | 单类事件超过 `maxBatch` 后全部最终送达、溢出告警与顺序 |
| 目录扫描 | [libraryStore.test.ts](file:///e:/music%20player/electron-v2/tests/unit/libraryStore.test.ts#L286-L304) 覆盖 IPC 整体拒绝 | 根目录与部分子目录 `readdir` 失败、空数组但扫描不完整 |
| 插件依赖 | [pluginManifest.test.ts](file:///e:/music%20player/electron-v2/tests/unit/pluginManifest.test.ts#L43-L59) 验证独立清单函数能检环 | 通过真实 `PluginManager.load/enable` 注册循环依赖，防止“测试了未接入函数” |
| 备份与导入 | 现有 DataBackup 测试覆盖基础流程 | 插件统计/续播、两个新增设置的即时恢复、嵌套字段类型错误与部分导入回滚 |
| 桌面背景 | 未找到专门的真实频谱或 OS 窗口行为测试 | 主窗口分析器数据到桌面窗口的端到端断言；点击穿透、焦点、无数据状态 |
| 详情快捷保存 | 未找到发行字段快捷键回归 | 仅修改发行日期/公司/平台后 Ctrl/Cmd+Enter 必须保存最新值 |

## 6. 已确认的正面控制

- 三个窗口均配置 `sandbox:true`、`contextIsolation:true`、`nodeIntegration:false`。
- 权限请求默认拒绝，页面导航和新窗口被阻止；外链限制为 HTTP/HTTPS。
- CSP 对脚本使用哈希，没有开放脚本 `unsafe-inline`。
- 广播频道存在白名单，迷你窗口控制有发送者校验。
- 媒体路径和自定义协议有 realpath 与授权根检查；问题在授权根可被 Renderer 自行扩大，而非完全没有路径校验。
- 安全扫描未发现 `dangerouslySetInnerHTML`、危险 `eval`、`new Function` 等高风险 Renderer sink。
- `.secrets` 已被 `.gitignore` 排除，本地 PFX 未被 Git 跟踪；源码中的口令仍需移除并轮换，不能只删除当前文本。
- 数据治理清理对“整体 stat 不可用”和未返回路径有保守保护；启动 `pruneStaleSongs` 的逐项错误分类仍是独立缺陷。
- Chokidar 在非 polling 场景默认启用 `atomic`，可缓解典型编辑器原子替换事件，因此未把该候选夸大为必现误删。

## 7. 建议整改顺序与验收门槛

### P0：恢复可信构建与回归门禁

1. 定位并修复 AUD-016 的可重复构建错误、AUD-017 及 AUD-024 的稳定失败；并发 coverage 中额外的两项时序失败保持为资源竞争观测，不混入稳定回归数。
2. 在干净目录执行 type-check、lint、全量单测、`vite build`、`verify-dist`。
3. 修正 AUD-024 的测试同步/定位器问题及 AUD-025～AUD-027 后重跑 66 项 Electron E2E；禁止把 flaky、skip、did not run 或“已启动”计为发布通过。

### P1：保护用户数据与特权边界

1. 修复 AUD-001、AUD-002，并补权限拒绝、网络盘断连、批量异常故障注入测试。
2. 升级 Electron（AUD-022），处理 AUD-003、AUD-005 和开发供应链 AUD-023。
3. 对路径授权、快捷方式和签名结果做负向测试与产物验证。

### P2：修复核心功能与跨平台发布

1. 修复 AUD-012、AUD-013，双窗口验证真实频谱、焦点、点击穿透和资源占用。
2. 修复 AUD-018、AUD-019、AUD-020，在 Windows/macOS/Linux 干净环境构建和安装。
3. 修复文件监听、扫描、备份和导入问题（AUD-007～AUD-011），以及歌词空态分类（AUD-025）。

### P3：收尾性能与可维护性

处理 AUD-006、AUD-014、AUD-015、AUD-021，以及两项端到端性能预算（AUD-026、AUD-027），并提升关键数据路径和新增桌面功能的测试覆盖。测试覆盖率应作为趋势指标，不能用静态源码字符串守护替代行为测试。

### 建议的发布验收条件

- 所有 High 项关闭，Medium 项有明确处置记录。
- 三平台干净构建成功，Windows 安装器、主程序和卸载器签名验证符合发布策略。
- 权限/断连/越权故障不会删除曲库元数据。
- 备份导入对畸形数据完整拒绝且可回滚，插件数据按产品定义可恢复。
- 桌面背景显示真实数据或明确标注装饰模式，且不阻碍桌面交互。
- 全量单测、Electron E2E、依赖审计和产物完整性检查均产生本次运行的新鲜证据。

## 8. 复核撤回与保留意见

- **撤回“典型原子替换必致误删”**：Chokidar 5 默认 `atomic` 会把短窗口内 unlink+add 归一为 change；自定义聚合器的删除优先逻辑仍建议加测试，但证据不足以作为独立 Medium 缺陷。
- **封面清理与迷你导航未直接定为生产缺陷**：前者存在第二次上传尚未完成就读目录的测试竞态，后者使用已被移除的专用画布作为定位器；二者保留在 AUD-024 的测试可靠性问题中，修正测试后仍需复测尚未执行的功能断言。
- **更新问题降为 Low**：当前没有完整更新下载安装调用链，且带凭据构建会覆盖签名验证配置；保留是为了防止后续接通更新时继承危险默认值。
- **后台动画降为 Low**：已有约 30 fps 节流、离屏取消和 reduced-motion 支持，属于节能改进，不是失控渲染。
- **跨平台安装/桌面 OS 行为保留条件性表述**：静态缺陷成立，但本报告没有声称已在所有平台复现相同症状。
