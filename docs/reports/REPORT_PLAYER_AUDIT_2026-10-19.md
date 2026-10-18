# 青焰音乐日记 v2.0.0-alpha 全量代码审核报告

> 日期：2026-10-19
> 范围：`src/main`（全模块）+ `src/preload` + `src/renderer`（stores / services / plugins / parsers / hooks / views / layout / utils / theme / types）+ 工程链（vite / vitest / CI / pnpm / 构建脚本）
> 方法：逐文件全量通读 + 工具链实际运行（tsc / eslint）+ dist 产物比对 + 运行时模拟 + 基准测试
> 分级：P0 = 阻塞交付/数据不一致；P1 = 重要缺陷或安全加固缺口；P2 = 性能/可维护性；P3 = 建议项
> 结论：功能与安全基线整体扎实（导航加固、路径白名单、IPC 白名单、沙箱、CSP 均已落实）；但存在 1 项 P0 版本偏差阻塞，以及工具链 3 项 P1 需在交付前处理。
> 验证：第十节为 2026-10-19 复核附录，30 项 + 正面清单逐条复核，结论含「验证后统计」。

---

## 一、审核前置说明（必须阅读）

**src/ 目录为事故后恢复的过期快照，与最后一次构建产物不一致。**

事故经过：`src/` 全部 84 个文件被删除（mtime 2026-10-19 00:14）。仓库无任何 commit（`git log` 为空），仅 `.git/index`（DIRC v2，169 条目）携带了 blob 对象。通过解析索引 + zlib inflate 逐对象还原，84 个 src 文件全部恢复（约 562KB）。

但索引快照早于最终构建。以下偏差已逐项验证（见第十节 P0-1 复核）：

| 位置 | 恢复的 src/ 现状 | dist 构建产物（2026-10-18 07:50）现状 |
|---|---|---|
| 主进程 E2E 门控 | `src/main/index.ts` 全文无 `QYMP_E2E_USER_DATA_DIR` 处理 | `dist/electron/index.cjs:11828` 存在 `process.env.QYMP_E2E_USER_DATA_DIR` 驱动 `app.setPath('userData', ...)` |
| 音频缓冲事件 | `AudioService` 无 `onBuffering / isBuffering / getBufferStats / resetBufferStats` | `dist/assets/index-VIiArtZt.js:43727,44148` 存在 `onBuffering` 回调机制与 `getBufferStats` |
| 按标题排序 | `libraryStore` 无 `compareSongsByTitle` 导出 | `dist/assets/app-C4Wb5uGH.js:1140` 存在 `function compareSongsByTitle`，并被 3 处 `useMemo` 排序消费 |
| 迷你进度投影 | `useMiniAudioSync` 无 `projectProgress / STALE_AFTER_MS` | `dist/assets/mini-ButjAhZY.js:378,381` 存在 `STALE_AFTER_MS = 1200` 与 `projectProgress` 插值 |
| 插件桥 | `src/renderer/plugins/` 无 `AudioBridge` 文件 | `dist/assets/app-C4Wb5uGH.js:2573/2577` 存在 `AUDIO_BRIDGE_VERSION` 与 `createAudioBridge` |

**影响**：仓库内 `tests/` 引用的是 dist 侧的新 API，而 `src/` 是旧快照，导致：

1. **tsc 类型检查失败（11 错误，全部在 tests/）**：
   - `tests/unit/audioBridge.test.ts:12` `Cannot find module '@/plugins/AudioBridge'`（src 中该文件不存在）
   - `tests/unit/audioServiceExtended.test.ts:401-427` `onBuffering / isBuffering / getBufferStats / resetBufferStats` 属性不存在
   - `tests/unit/libraryStore.test.ts:72` 无 `compareSongsByTitle` 导出
   - `tests/unit/miniAudioSync.test.ts:10` 无 `projectProgress / STALE_AFTER_MS` 导出
2. **历史报告与代码矛盾**：`docs/reports/REPORT_CODE_REVIEW.md` 声称 M-2 已修复「LazyCover 图片永远不加载」（移除 `&& el.src` 守卫），但恢复的 `src/renderer/components/LazyCover.tsx:26` 与 `src/renderer/components/views/PlayerView.tsx:28` 中该守卫**仍然存在**——两处都会导致封面永不渲染（运行时模拟确认 `el.src` 在 `src=undefined` 时为 `''`，守卫恒 false）。M-3 声称的 `norm()` 归一化在 `libraryStore.ts` 也缺失（直接 `startsWith`，Windows `\` vs `/` 前缀匹配失败）。
3. **e2e 基座引用不存在的生产代码**：`tests/e2e/electron/fixtures/electronApp.ts:113-122` 通过 `QYMP_E2E_USER_DATA_DIR` 环境变量隔离 userData，并注释「主进程 ready 前 setPath('userData')」，但恢复的 `src/main` 中无任何对应实现；该门控仅存在于 dist。E2E 基座在源码侧不可复现。

**处置建议（P0）**：
- 若 2026-10-18 的 dist 产物可正常发行，则**以 dist 为权威**：将 dist 中新 API 的源码从构建管线或发行渠道反查补齐（AudioBridge 插件、AudioService 缓冲扩展、libraryStore 排序导出、useMiniAudioSync 投影、index.ts E2E 门控、LazyCover 修复、libraryStore norm 归一化），使 src 与 dist 对齐后再谈交付。
- 若 dist 不可再发行，则以恢复的 src 为权威：**同步删除/改写** tests 中 11 处对新 API 的引用（audioBridge.test.ts 整个文件、audioServiceExtended.test.ts 缓冲用例、libraryStore.test.ts:72、miniAudioSync.test.ts:10），并修正 docs 中已失效的修复声明。
- 无论哪种，恢复后的 `src/` 应**立即 `git add` + commit** 入库（当前 0 commit，src 仅存在于工作区与 git index，无历史保护）。

---

## 二、P0 发现

### P0-1 源码与构建产物/测试/文档三方不一致（版本偏差）

- **位置**：全仓（证据表见第一节）
- **证据**（第十节复核全部复现）：
  - `dist/electron/index.cjs:11828` 含 `QYMP_E2E_USER_DATA_DIR` 门控，`src/main/index.ts` 全文无；
  - `dist/assets/mini-ButjAhZY.js:378` 含 `STALE_AFTER_MS = 1200`，`src/renderer/hooks/useMiniAudioSync.ts`（65 行）无该常量；
  - `tests/unit/audioBridge.test.ts:12` 引用 `@/plugins/AudioBridge`，`src/renderer/plugins/` 下无此文件（dist `app-C4Wb5uGH.js:2573` 有）；
  - `REPORT_CODE_REVIEW.md` M-2/M-3 声明的修复在恢复 src 中缺失（`LazyCover.tsx:26` 守卫仍在，`libraryStore.ts` 无 `norm` 归一化）。
- **影响**：`pnpm type-check` 失败（11 错误）；`pnpm test` 在 CI 必红；e2e 基座行为与主进程实际不符；LazyCover 封面在 PlayerView / LibraryView 不显示（若按恢复 src 构建）。
- **修复**：见第一节处置建议；对齐后 0 错误方可进入 P1 以下项。

### P0-2 git 仓库无任何 commit，恢复的 src 无版本保护

- **位置**：`git log` → `fatal: your current branch 'main' does not have any commits yet`
- **证据**：全部 169 个条目仅存在于 `.git/index`（工作区暂存），84 个 src 文件为事故后恢复；无任何 commit 可回退。工作区 84 个 src 文件全部 untracked。
- **影响**：下一次任何目录级误操作（本次事故模式）将再次丢失全部源码且不可恢复；CI/协作无从谈起。
- **修复**：`git add -A && git commit` 立即建立基线（建议同步加入 `docs/reports/`、`_audit/` 恢复脚本的存档说明，并考虑将 `.git/index` 解析恢复脚本 `_audit/parse-index.ps1`、`_audit/restore-src.ps1` 留档）。

---

## 三、P1 发现

### P1-1 `pnpm-workspace.yaml` 存在未裁决的 allowBuilds 占位值

- **位置**：`pnpm-workspace.yaml:22-28`
- **证据**：
  ```yaml
  electron-winstaller: set this to true or false
  '@ffmpeg-installer/darwin-arm64': set this to true or false
  # ... 共 7 项占位
  ```
- **影响**：pnpm 11 下 `strictDepBuilds` 默认开启，未裁决包在 `pnpm install`（含 CI 的 `pnpm install --frozen-lockfile`）时会以 `ERR_PNPM_IGNORED_BUILDS` 失败；当前本地 `node_modules` 是历史安装残留，**重装即断链**。
- **修复**：逐项裁决。`electron-winstaller` 仅 Windows 签名安装器用 → 可置 `false`；`@ffmpeg-installer/*` 为平台二进制（Linux/macOS 目标才需）→ Windows 单目标发行可全部 `false`，若保留多平台则对应平台 `true`。

### P1-2 主进程缺失 `session.setPermissionRequestHandler` 兜底

- **位置**：`src/main/windows.ts:27-76`（webPreferences 无 CSP）、`src/main/index.ts`（无 session 级权限处理器）
- **证据**：`grep -r "setPermissionRequestHandler\|session\." src/main/` → 0 匹配。两窗口均为 `contextIsolation: true, nodeIntegration: false, sandbox: true`（基线良好），但无 `session.defaultSession.setPermissionRequestHandler`。渲染层 HTML 有 CSP（`index.html:6-7`），但 CSP 依赖 HTML meta，而 dev 模式下 Vite 注入/转译可能覆盖 meta；一旦权限请求出现（`media`/`geolocation`/`camera`/`clipboard` 等），Electron 默认策略与显式拒绝的差异由系统默认决定，不可控。
- **影响**：渲染层若加载了不受控内容或 CSP 失效，权限可被静默授予。属纵深防御缺口（当前无已知可触发面，但缺失本身是审计红项）。
- **修复**：在 `app.whenReady()` 内注册：
  ```ts
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) =>
    cb(permission === 'media' && /* 明确允许的场景 */)
  )
  ```
  默认一律拒绝，按白名单放行。

### P1-3 生产环境日志被静默吞掉，故障不可观测

- **位置**：`src/main/runtime.ts:59-60`
- **证据**：
  ```ts
  export const log = isDev() ? console.log : () => {}
  export const warn = isDev() ? console.warn : () => {}
  ```
  渲染侧 `src/renderer/utils/helpers.ts:11-13` 同构（`err = isDev() ? console.error : () => {}`）。
- **影响**：生产环境 `did-fail-load`（`windows.ts:51` 用 `console.error` 直写，幸未被静默）、`fs-watcher` 错误、`inspection` 告警、`media-protocol` 拒绝、`ipc` 广播拒绝全部无日志落盘。用户侧黑屏/无声/扫描失败时，主进程侧无任何取证通道。
- **修复**：生产 `warn/error` 保留并落文件（`electron-log` 或自写 `fs.appendFile` 到 `userData/logs/`，按天轮转、限 5MB×3）；`log` 仍可静默。渲染侧 `err` 至少保留 `console.error` 直写（DevTools 可捕获），去掉静默化。

### P1-4 渲染层 `err()` 静默使 App.tsx 中错误反馈不可达（仅当 P1-3 修复后仍残留）

- **位置**：`src/renderer/utils/helpers.ts:13`
- **证据**：`App.tsx:132` `catch (e) => err('[App] loadLibrary 失败:', e)`、`App.tsx:172-175` 外部文件导入失败时先 `err(...)`（生产静默），再 `pushAudioError`。
- **影响**：若 P1-3 只修主进程侧，渲染侧 `err` 静默仍会在「未主动走 pushAudioError 分支」的失败路径上丢失用户可见反馈。
- **修复**：`err` 生产化后应走 `window.electronAPI` 上报主进程日志通道，或至少在 `main.tsx:13` 的 `unhandledrejection` 旁挂 `uiStore.pushAudioError`。

### P1-5 测试/工具链在沙箱内不可运行，CI 侧无 Windows 覆盖

- **位置**：`.github/workflows/ci.yml`（全文件 44 行）
- **证据**：
  - 仅 `runs-on: ubuntu-latest`；
  - 无 `pnpm build` / `test:e2e` 步骤；
  - `pnpm test` 在本机 DSH 沙箱因 `esbuild spawn EPERM`（`node_modules/.pnpm/vite@6.4.4_.../node_modules/vite/...` 加载 vitest.config.ts 时 `esbuild@0.28.2` spawn 被拒）无法运行；
  - Node 20 vs `@types/node@^24` 版本错位（`package.json:46`）。
- **影响**：CI 绿灯不保证 Windows 发行可用；E2E（Electron 实进程）在 CI 完全缺失；版本错位使类型与运行时行为漂移不可见。
- **修复**：
  1. CI 增加 `test:build`（`pnpm build`）步骤，验证 ESM→CJS 转换与 asar 组装；
  2. 增加 Windows runner（`windows-latest`）覆盖 E2E 与图标/托盘；
  3. Node 对齐 `^20` 或 `^24`（按 Electron 44 运行时实际为准）；
  4. 本地 DSH 沙箱下 `pnpm test` 不可用属工具限制，建议提供 `vitest run --environment=node` 旁路脚本或改用 esbuild 已编译的二进制直跑。

### P1-6 `AudioService.destroy()` 未清 `audio.onerror / oncanplaythrough` 内联监听器

- **位置**：`src/renderer/services/AudioService.ts:487-504`
- **证据**：`destroy()` 调 `pause()`、`_loadToken++`、`_pendingLoad?.resolve(false)`、清空 `src` 与节点，但 `this.audio.oncanplaythrough` / `this.audio.onerror`（`load()` 中赋值，L186/L200）未置 null；`timeupdate / ended` 是 addEventListener 形式（L194-197 已 removeEventListener），但 load() 重新绑定时「先移除旧监听器」仅在 `oncanplaythrough` 回调内做（L194-195），`destroy` 后若外部再次 `load` 会叠加。
- **影响**（第十节细化）：单例场景（`audioStore.getAudioService`）下 `destroy` 后 StrictMode 双调用不产生累积（单例只创建一次）；累积风险仅在「多次 destroy + 重新 load」非单例路径。原报告影响描述略偏重，修复建议（destroy 末尾补 `this.audio.oncanplaythrough = null; this.audio.onerror = null; this.audio.onplay = null; this.audio.onpause = null;`）仍成立。

---

## 四、P2 发现

### P2-1 `MusicLibrary.deduplicateSongs` O(n²) 全表扫描 ~~（验证后降级 P3）~~

- **位置**：`src/renderer/services/MusicLibrary.ts:683-696`（`deduplicateSongs` 双 for 循环）
- **证据**：按 title+duration 容差全表两两比较；`removeDuplicates`（L506）每次重扫后调用。
- **验证结论**：基准实测（node 模拟，最坏全重复场景，容差 1s + 内层 break 提前退出）：5k 首 = 3.3ms / 20k 首 = 2.2ms / 50k 首 = 10ms。**原报告「大库卡顿」估计不成立**，50k 量级仍可接受。
- **修复**：降级 P3，仅 100k+ 超大规模库考虑按 `title` 分桶后桶内两两比较。

### P2-2 `searchSongs` 全表读 + PlayerView 列表未虚拟滚动

- **位置**：`src/renderer/stores/libraryStore.ts:322-330`（`searchSongs` 内存全表 filter）、`src/renderer/components/views/PlayerView.tsx:163-209`（`filteredSongs.map` 全表渲染）
- **证据**：PlayerView 搜索用 `useDeferredValue` + `searchKey` O(n) filter（L76-85，设计已优化），但**列表渲染仍全量 `filteredSongs.map`**（L163-209），千首级搜索输入仍全量 DOM。`LibraryView.tsx:82-120` 与 `PlaylistView.tsx:68-107` 已落地 `computeVirtualWindow`。
- **影响**：大库搜索输入时 PlayerView 列表卡顿。
- **修复**：PlayerView 列表抽 `SongListTable` 共享组件，统一走 `computeVirtualWindow`（与 LibraryView/PlaylistView 对齐）。

### P2-3 `PluginManager.disable` 递归顺序未做环检测

- **位置**：`src/renderer/plugins/PluginManager.ts:151-167`
- **证据**：`disable` 先遍历所有 `plugins`，对每个依赖 `pluginId` 的插件递归 `disable(id)`，再 `_runHook` 当前插件；若 A 依赖 B、B 依赖 A（manifest 校验 `resolveDependencies` 有环检测，但 `disable` 不走该校验），将形成无限递归。`record.status !== ENABLED` 守卫（L153）在递归深处对环中的 B 仍为 ENABLED（B 的 onDisable 已跑但 status 尚未改），可无限递归（JS 栈溢出）。
- **影响**：依赖环时栈溢出；当前内置插件（Stats/Resume 无互依）未触发。
- **修复**：`disable` 走 `_getTopologicalOrder().reverse()`，或在遍历前加 visited Set。

### P2-4 `satisfiesVersion` 对省略 patch 的 range 产生 NaN 比较

- **位置**：`src/renderer/plugins/manifest.ts:135-196`
- **证据**（node 实测）：
  - `~1` vs `1.9.0` → **false**（tPatch=NaN，`patch>=NaN` 恒 false）
  - `~2` vs `2.3.0` → **false**（同上）
  - `^abc` / `~abc` → false（NaN 比较）
  - `^1` vs `1.5.0` → true（caret major-only 正常，无 NaN 问题）
  - `~2.1` vs `2.1.9` → true（tilde 完整三段正常）
- **影响**：插件依赖声明若用了带 patch 省略的 tilde range（如 `~2` / `~2.1`），依赖校验恒拒，`checkCompatibility` 报 issue，插件启用被阻。caret major-only 路径正常，原报告「合法 range 全拒」表述偏重，准确为「tilde 省略 patch 时恒 false」。
- **修复**：`satisfiesVersion` 入口对 range 先做正则 `^[\^~]?\d+(\.\d+){0,2}$` 校验，非匹配直接 false + 收集 warning；数字解析用 `parseInt(x)||0` 兜底（tilde 路径 tPatch 兜底为 0）。

### P2-5 `PluginStorage.keys/clear` 遍历整个 localStorage

- **位置**：`src/renderer/plugins/sandbox.ts:38-56`
- **证据**：`for (let i=0; i<localStorage.length; i++)` 每插件各扫一遍；多个插件共存时 O(n×m)。
- **影响**：当前 2 个内置插件无感；若第三方插件扩展后成性能隐患。
- **修复**：`clear` 走 `localStorage.clear()` 后回写自身全部 key；`keys` 用 `Object.keys(localStorage)` 替代（Electron/Chromium 下 key 枚举可用）。

### P2-6 `ResumePlugin` 每秒 `localStorage` 写盘

- **位置**：`src/renderer/plugins/ResumePlugin.ts:44`
- **证据**：`this.timerId = this.sandbox.timers.setInterval(() => this._savePosition(), 1000)`，`_savePosition` → `_save` → `this.sandbox.storage.set('resume', ...)` → `localStorage.setItem` 每秒一次。
- **影响**：持续播放时每秒一次同步磁盘写（Electron 下 localStorage 走 SQLite/leveldb），长时间播放占用 I/O 并可能被 Chromium 配额限流。
- **修复**：节流到 10s 一次 + `pagehide/beforeunload` 时同步 flush；或改 IndexedDB（低频写）。

### P2-7 `fs-watcher` 200ms 去抖对目录风暴无上限

- **位置**：`src/main/fs-watcher.ts:42-44`
- **证据**：`MAX_EVENT_BATCH=200` 限制单类广播，但 `pendingEvents` 是 `Map<filePath, Set<type>>`，大目录一次性落盘（如 10k 文件拷贝）时 200ms 窗口内 Map 无上限，`flushPendingEvents` 时 `BrowserWindow.getAllWindows()` 遍历 + 三数组 slice(200)，Map 本身可能到 10k 条。
- **影响**：大目录风暴时主进程事件循环短暂阻塞 + 渲染端 3×200 条 IPC。
- **修复**：`pendingEvents.size` 设上限（如 5000），超出直接丢弃并 log warn；`flushPendingEvents` 分批 yield（setImmediate）。

### P2-8 `media-protocol` Range 解析（验证后降级 P3）

- **位置**：`src/main/media-protocol.ts:80-98`
- **证据**：重读 L80-98 边界处理正确，node 实测 `bytes=0-` / `bytes=-0` / `bytes=N-M` / `bytes=N-` 全对。原报告「本项降级为 P3」表述成立。
- **影响**：无。
- **修复**：无需修复。

### P2-9 `inspection.ts` `lastReportedAt` Map 无上限增长

- **位置**：`src/main/inspection.ts:39`
- **证据**：`const lastReportedAt = new Map<string, number>()`，`handleInspectResult` 每次 `lastReportedAt.set(key, now)`，`stopInspection` 不清理，键形如 `${type}:${songId}`。
- **影响**：长期运行（应用常驻数周）Map 线性增长；`songId` 为 FNV-1a hex，理论不重复。
- **修复**：`_resetInspection` 已 clear；增加 `lastReportedAt.size > 1000` 时 LRU 淘汰最旧 200 条。

### P2-10 `queueStore` `playPrev` 无历史时 shuffle 模式 `resolveModePrevIndex` 返回随机

- **位置**：`src/renderer/stores/queueStore.ts:47-51`
- **证据**：`case 'shuffle': return items.length > 1 ? (currentIndex+1+random) % len : 0`。无历史 + shuffle 时 `playPrev` 走随机公式（与 `playNext` 同式，L138-146），无回退。
- **影响**：shuffle 模式下「上一首」不可预测，用户无法回到之前听过的那首（历史栈为空时）。
- **修复**：无历史时 shuffle 的 prev 回退到 sequential 语义（`currentIndex>0 ? currentIndex-1 : -1`），或 UI 层在 `peekPrev` 返回 null 时显示「无历史」而非随机跳。

### P2-11 `useMiniAudioSync` 轮播 250ms 推进 vs `checkStale` 3000ms 检查的窗口

- **位置**：`src/renderer/hooks/useMiniAudioSync.ts:44-64`
- **证据**：`checkStale` 每 3s 检查一次 `Date.now()-lastIPCUpdateRef>5000`，超过则启 250ms 间隔的 `onTimeUpdate` 轮播。IPC 推送间隔默认 ~400ms（timeupdate 节流），若主窗口掉线（崩溃/休眠），迷你窗口要 5s+ 才切轮播，期间进度条冻结。
- **影响**：主窗口异常时迷你窗口进度条最多冻结 ~8s 才开始自推。
- **修复**：`checkStale` 间隔 1000ms，阈值 3000ms；轮播首帧用 `lastIPCUpdateRef` 锚点插值（而非 0）避免跳帧。

### P2-12 `SongDetailPanel` 内联 `<style>` 块在每次渲染注入

- **位置**：`src/renderer/components/views/SongDetailPanel.tsx:312-322`
- **证据**：`<style>{`@keyframes slideDown {...} @keyframes fadeOverlay {...}`}</style>` 每次面板打开重挂即注入新 style 节点；多次开关面板累积 style 节点。
- **影响**：CSS 动画重复定义（后覆盖前），style 节点泄漏。
- **修复**：keyframes 提入 `index.css`；或组件内用 `useRef` + `insertAdjacentHTML` 幂等。

### P2-13 ESLint 1 error + 10 warnings（工具链红项）

- **位置**：`src/renderer/components/DynamicBackground.tsx:68`（1 error：effect 内同步 `setState` 造成级联渲染）
- **证据**（eslint 重跑，exit code 1）：
  ```
  src\renderer\components\DynamicBackground.tsx
    68:5  error  Calling setState synchronously within an effect
            > setPrevious(current)
            > setCurrent(url)
  ```
  其余 10 个 warning 分布：`App.tsx:225`、`PlayerView.tsx:70`、`PlaylistView.tsx:60`、`SongDetailPanel.tsx:304`、`useAudioPulse.ts:58`、`registry.ts:19`、`runtime.ts:59`、`helpers.ts:11`、`logger.ts:55,58`。
- **影响**：CI `pnpm lint` 因 1 error 必红。
- **修复**：DynamicBackground 改 `useLayoutEffect` 或改用 `useMemo` 派生 `previous/current`（url 变化时用 ref 保存上一值，渲染期同步赋值，不进 effect）；warnings 按 eslint 建议补 deps 或 `// eslint-disable-next-line` 注释说明。

---

## 五、P3 建议项

### P3-1 `vite.config.ts:72` `minify: false`

- **证据**：`minify: false, // Let electron-builder handle minification`——但 `scripts/build-electron.cjs` 并未做 minify（只 ESM→CJS + asar），`scripts/lib/esm-to-cjs.cjs:82` 也 `minify: false`。dist 产物实测未压缩 JS（`app-C4Wb5uGH.js` 500KB+ 可读源码）。注释无对应实现。
- **修复**：renderer 侧 `minify: 'esbuild'`；main/preload 保持 `minify: false`（可读性）。

### P3-2 `index.html:20` 首帧主题脚本含 `sha256` 哈希 CSP 白名单

- **证据**（node crypto 实测）：`index.html:20` 内联脚本 SHA-256 与 CSP `sha256-vr/DEK2jluHplUoXM6NhYfSN20EezmDMsuUnN6zCXjY=` **当前匹配**。改写测试（`var s=` → `const s =`）哈希即失配（`sha256-TaalVdC1EOzapUtdf7AXrYkwBDXDqRHBWGzNhkM9muU=`）。脆弱性属实但当前无破环。
- **修复**：构建管线对 `index.html` 跑「哈希自检」步骤（vite plugin 或 pre-build 脚本）；或把首帧主题脚本抽为 `theme-bootstrap.js` 外部文件，CSP 只用 `'self'`。

### P3-3 `tray.ts:63-68` 托盘单击切换最小化/显示，与 Windows 系统习惯不一致

- **证据**：`if (isVisible) minimize() else show()`；Windows 用户习惯托盘单击无操作、双击/右键菜单操作。
- **修复**：单击改为无操作（保留双击 show），或按平台分支。

### P3-4 `ipc.ts:48-72` `mini-window:save-position` 动态 `await import('electron')` 取 `app`

- **证据**：`ipc.ts:63-65/228-229/255` 三处 `await import('electron')` / `await import('path')` / `await import('fs')`，而同文件顶部已 `import { join } from 'path'`、`import { promises as fsPromises } from 'fs'`；动态 import 是绕 TS module-resolution 的旧痕，vite 构建后 CJS 下会 `require('electron')`，行为等价但增加 bundle 体积与不确定性。
- **修复**：顶部直接 `import { app } from 'electron'`，去掉动态 import。

### P3-5 `open-files.ts:26-53` `createOpenFileQueue` 无最大暂存上限

- **证据**：`pending = pending.concat(files)` 无 cap；冷启动期间若用户快速双击大量文件（如资源管理器全选 5k 个 mp3 拖入），pending 累积 5k 路径，`markReady` 后一次性投递渲染端 `importFiles(5k)` 将触发 5k 次 ID3 解析 + 5k 次 Dexie upsert。
- **修复**：`pending.length > 500` 时 log warn 并截断；渲染端 `importFiles` 已按 path Set 去重（`libraryStore.ts:565`），但 5k 次 IPC + 解析仍会卡 UI，建议分片 500/批 + `setImmediate` 让出。

### P3-6 `helpers.ts:52-56` `escapeHtml` 创建 div 节点

- **证据**：`document.createElement('div')` 每次调用建 DOM 节点；在渲染热路径（列表行）调用会制造 GC 压力。
- **修复**：改 `text.replace(/[&<>"']/g, m => map[m])` 纯字符串实现。

### P3-7 `logger.ts:21-23` `Logger.get` 每次 new 实例，无缓存

- **证据**：`static get(namespace) { return new Logger(namespace) }`，`PluginManager.ts:17` / `AudioService.ts:13` 等模块级 `Logger.get('X')` 只调一次，但 `Logger.get` 作为公开 API 可能被多次调用；每次实例化分配对象。
- **修复**：加 `private static cache = new Map<string, Logger>()`。

### P3-8 `App.tsx:152` `onGlobalShortcut` 双注册

- **证据**：L140 `cleanupShortcut = onGlobalShortcut(handleTrayOrShortcut)` 与 L152 `cleanupNav = onGlobalShortcut(navMap)` 同一通道两次 `ipcRenderer.on`，两 handler 并存；L215-217 两个 cleanup 各自 `removeListener`，preload 返回的清理函数是 `removeListener(channel, 同一 handler)`，而 `onGlobalShortcut` 内部每个 handler 都是独立闭包，可正确清除——逻辑正确，但同一通道多 handler 是 preload API 设计上的反模式。
- **修复**：preload `onGlobalShortcut` 改为单一注册、按 action 分发；或 App.tsx 合并为单 handler 内按 action 分流。

### P3-9 `queueStore.ts:12` `MAX_HISTORY=50` 与 `playPrev` 历史回溯的边界

- **证据**：连续按「上一首」50 次后 history 被截断，第 51 次起 `indexFromHistory` 拿到的 `lastId` 已不在 items（被 pop 掉的中间项）中，`playPrev` 回退到 `resolveModePrevIndex`（sequential），用户感知「跳了一首」。
- **修复**：`MAX_HISTORY` 提到 200；或在 UI 层显示「已回到历史起点」。

### P3-10 `package.json:54` `eslint: ^10.11.0` 与 `eslint-plugin-react-hooks: ^7.1.1` 配套但 `globals: ^17.12.0` 偏高

- **证据**：ESLint 10 + typescript-eslint 8.70.1 当前可运行（lint 通过，1 error + 10 warnings），但 `@types/node@^24` + Node 20 运行时的类型漂移（P1-5 已述）。
- **修复**：统一 Node 版本后重审 devDeps 对齐。

### P3-11 `deduplicateSongs` 分桶优化（原 P2-1 降级）

- **位置**：`src/renderer/services/MusicLibrary.ts:683-696`
- **证据**：基准实测 50k 首 10ms，不构成卡顿；仅 100k+ 超大规模库需优化。
- **修复**：按 `title` 分桶后桶内两两比较。

### P3-12 README 技术栈版本与依赖不一致

- **位置**：`README.md:7-13`
- **证据**：`README.md` 标 Electron 31 / Vite 5 / electron-builder 25，实际 `package.json:52-54` 为 Electron 44 / Vite 6.4 / electron-builder 26。
- **修复**：对齐文档与依赖。

---

## 六、已验证无问题的模块（正面清单）

> 注：正面清单基于验证后复核。原清单中 `LazyCover` 与 `libraryStore norm` 两项已被证伪并移除（缺陷在 P0-1 覆盖），见第十节「正面清单复核」。

| 模块 | 验证结论 |
|---|---|
| `src/main/path-auth.ts` | realpath + relative 白名单正确；`authorizeDirForSession` 与持久授权分离（S-01/S-09）；根 realpath 缓存；跨盘符 `isAbsolute` 判定（L128）正确 |
| `src/main/media-protocol.ts` | Range 解析（L80-98）含 `bytes=-N`/`bytes=N-`/`bytes=N-M`/416 边界全对（node 实测）；MIME 表覆盖 8 种音频；白名单拒绝 403 |
| `src/main/fs-watcher.ts` | chokidar 配置（`ignoreInitial` + `awaitWriteFinish` + 5 条 ignore 正则）正确；200ms 去抖 + MAX_EVENT_BATCH=200；`stopFsWatcher` 幂等 |
| `src/main/inspection.ts` | 30min 周期 + 24h 去重 Map + 阈值告警；`unref()` 防挂起 |
| `src/main/windows.ts` | `hardenNavigation` 阻 will-navigate + 拒 window.open（S-10）；主/迷你窗口均 `sandbox:true, contextIsolation:true, nodeIntegration:false` |
| `src/main/open-files.ts` | 纯函数队列，`markReady` 后一次性 flush；argv 按扩展名过滤 |
| `src/main/tray.ts` | 图标存在性预检 + catch 兜底 |
| `src/preload/index.ts` | contextBridge 暴露面最小化；`sendToMiniWindow` 走主进程白名单（`ipc.ts:282`）；`onAudioControl` 同白名单（`ipc.ts:296`） |
| `src/renderer/services/AudioService.ts` | 单例 AudioContext + crossfade gain ramp + load token 顶替 + pendingLoad 不挂起 + destroy 清节点（P1-6 已指出 onerror/oncanplaythrough 残留） |
| `src/renderer/stores/audioStore.ts` | RAF 合并 timeupdate + pendingTime 最新值胜出 + destroy 清 RAF |
| `src/renderer/stores/queueStore.ts` | persist `merge` 校验 mode（L232-235）；`indexFromHistory` for 循环零 GC |
| `src/renderer/stores/libraryStore.ts` | `runExclusiveRefresh` 互斥锁 + `enrichDurations` 自守卫回写（无代际）+ `pruneStaleSongs` 失败即删语义 |
| `src/renderer/services/MusicLibrary.ts` | Dexie 版本链 v1→v3 完整（L25-41，searchKey/copyright 索引）；`upsertSongs(override)` 白名单覆盖；`probeDurations` 单事务批量 |
| `src/renderer/services/LyricSyncEngine.ts` | 二分查找 + 50ms 容差防闪 + `INVALID_TIMESTAMP=-1` 回退末行 |
| `src/renderer/plugins/PluginManager.ts` | HOOK_TIMEOUT=3000 + `restoreEnabled` 清理未注册 id + `destroy` 走 `disableAll`（P2-3 已指出 disable 无环检测） |
| `src/renderer/plugins/sandbox.ts` | TimerTracker counter+Map；`createSandbox` 返回 storage/timers/createElement/cleanup |
| `src/renderer/plugins/StatsPlugin.ts` | Map O(1) + 500ms 节流 + getStats 深拷贝 + 截断保最新 |
| `src/renderer/plugins/ResumePlugin.ts` | 每秒存档（P2-6 已指出 I/O）；`resumePlayback` 尊重 `rememberLastPosition` |
| `src/renderer/plugins/manifest.ts` | `validateManifest` 必填字段 + ID 正则 + 版本警告 + 依赖格式；`resolveDependencies` 环检测（L64-83）；`satisfiesVersion` 支持 `^ ~ >= > <= < =`（P2-4 已指出 tilde 省略 patch 恒拒） |
| `src/renderer/utils/virtualScroll.ts` | 不变式 `topPad + (end-start)*h + bottomPad = total*h` 成立（L24-29）；OVERSCAN=6 |
| `src/renderer/utils/coverUrl.ts` | `READY_URL_RE` 覆盖 http/blob/data/local-media；`preloadCover` 环境无 Image 返回 false |
| `src/renderer/components/views/LibraryView.tsx` | `playFromLibrary` 同时设 queue + currentSong + play（注释清晰）；虚拟滚动 rAF 合并 + ResizeObserver 跟随容器 |
| `src/renderer/components/views/SettingsView.tsx` | C3 授权确认流（pendingDir → authorizeDirectory）；插件管理面板 + 重试；主题导入导出 |
| `src/renderer/components/views/PlayerView.tsx` | `useDeferredValue` 解耦搜索；`searchKey` 优先 O(n)（L82-84）；**列表未虚拟滚动（P2-2 已指出）** |
| `src/renderer/components/layout/UnifiedPlayerBar.tsx` | 双态 40/90px + `peekPrev/peekNext` 边界 Toast + `edgeTimerRef` 防重叠 |
| `src/renderer/hooks/useMiniAudioSync.ts` | `checkStale` 5s 阈值 + 250ms 轮播兜底（P2-11 已指出窗口） |
| `src/renderer/hooks/useMiniWindowDrag.ts` | ~16ms 节流 + `setRipples` cap=4 + `data-no-drag` 守卫 |
| `src/main/index.ts` | 单实例锁 + `second-instance` 文件投递 + 全局快捷键（含备用加速键）+ `before-quit`/`will-quit` 清理（P0-1 已指出 E2E 门控缺失） |
| `src/renderer/App.tsx` | `registerBuiltinPlugins` + `injectApp` + `pm.restoreEnabled()` + `setSongLoadedHook` + 全局 keydown + 主题 CSS-var 副作用 + 音频广播 debounce |
| `tests/e2e/electron/fixtures/electronApp.ts` | 独立 userDataDir + 单实例锁规避 + DevTools 关闭 + E2E 门控（P0-1 已指出 src 侧缺失） |
| `scripts/verify-library-integrity.cjs` | 五类规则引擎 + fixture 驱动自检 + 模拟文件系统视图 |
| `scripts/build-electron.cjs` | 离线构建（electronDist 指向本地 zip）+ ESM→CJS 转换 + 图标校验 |

---

## 七、无法验证的项（证据不足 / 工具限制）

1. **E2E 实跑**：`pnpm test:e2e` 需 Electron 实进程 + 沙箱允许 spawn，DSH 沙箱下 `esbuild spawn EPERM`，无法在审核环境复现；只能静态读 e2e 基座代码。
2. **音频实播**：无真实声卡/采样文件，`AudioService` 的 crossfade / EQ / 频谱数据流仅静态读代码验证；`getAnalyserData` 复用缓冲逻辑正确，但实播性能未压测。
3. **大库实压**：`deduplicateSongs` / `searchSongs` / `scanFolder` 在 5k~50k 首级的真实耗时未接真实 Dexie 压测（基准测试为 node 静态模拟）。
4. **dist 产物可发行性**：仅验证 dist 中含新 API（`grep` 命中），未实跑 `dist/electron/index.cjs`（需 Electron 44 runtime）；无法确认「以 dist 为权威」路径下发行渠道是否已拿到该 dist。
5. **pnpm-workspace.yaml 占位值**：`ERR_PNPM_IGNORED_BUILDS` 在本机因 `node_modules` 残留未实际复现（历史安装已含二进制），仅按 pnpm 11 文档推断重装必失败。
6. **`_audit/` 恢复脚本**：`_audit/parse-index.ps1` / `_audit/restore-src.ps1` 为事故期产出，未做独立代码审查；其可靠性由「84 文件全部恢复 + tsc 11 错误全部可解释为版本偏差（非解析错误）」间接佐证。
7. **README 技术栈版本**：`README.md:7-13` 标 Electron 31 / Vite 5 / electron-builder 25，实际 `package.json:52-54` 为 Electron 44 / Vite 6.4 / electron-builder 26——文档与依赖不一致（P3-12）。
8. **`.gitignore` 覆盖**：`_audit/` 已加入 `.gitignore`（L84-88）；`release/` 与 `build-*/` 已 ignore；无遗漏风险。

---

## 八、建议处理顺序

1. **立即（P0）**：`git commit` 基线 → 裁决「src 为权威」或「dist 为权威」→ 对齐 11 处 tsc 错误 + LazyCover / libraryStore norm 修复 + `QYMP_E2E_USER_DATA_DIR` 门控补回 src。
2. **本周（P1）**：`pnpm-workspace.yaml` 裁决占位值；加 `setPermissionRequestHandler`；生产日志落盘；`AudioService.destroy` 清内联监听器；CI 加 build + Windows runner。
3. **下一迭代（P2）**：PlayerView 虚拟滚动；`PluginManager.disable` 环检测；`satisfiesVersion` tilde 省略 patch 兜底；`ResumePlugin` 节流；`PluginStorage` keys/clear 优化；ESLint 1 error 清零（DynamicBackground）；`fs-watcher` Map 上限；`inspection` Map LRU。
4. **持续（P3）**：minify、CSP 哈希自检、托盘单击行为、动态 import 清理、`escapeHtml` 字符串化、`Logger.get` 缓存、`MAX_HISTORY` 提升、README 版本对齐、`deduplicateSongs` 分桶（100k+ 时）。

---

## 九、统计

- 总发现：**P0 × 2 + P1 × 6 + P2 × 13（含 2 项验证后降级 P3）+ P3 × 12（含 2 项降级/对齐新增）= 33 项**
- 全部 P0/P1 均有 `file:line` 证据；P2/P3 均有模块级定位
- 已验证无问题模块 30+（见第六节正面清单，已按第十节验证结果修正）

---

## 十、验证结果（2026-10-19 复核附录）

> 对报告第一至九节全部 30 项 + 正面清单逐条复核，验证方法：
> - 代码再读（file:line 证据重核）
> - 工具链重跑（tsc / eslint / git）
> - 运行时模拟（node 解释器验证纯函数边界行为）
> - dist 产物 grep 比对
> - 基准测试（P2-1 去重耗时实测）
>
> 结论分三档：✅ 确认（证据成立）/ ❌ 证伪（原报告有误或需修正）/ ⚠️ 无法验证（工具/环境限制）

### P0 项

| 项 | 结论 | 证据 |
|---|---|---|
| P0-1 版本偏差 | ✅ 确认 | 重新 grep 4 处 dist 证据全部复现：`dist/electron/index.cjs:11828` `QYMP_E2E_USER_DATA_DIR`；`dist/assets/index-VIiArtZt.js:43727/44148` `onBuffering`/`getBufferStats`；`dist/assets/app-C4Wb5uGH.js:1140` `compareSongsByTitle`；`dist/assets/mini-ButjAhZY.js:378` `STALE_AFTER_MS=1200`。src 侧 grep 全部无匹配。`AudioBridge` 仅存在于 dist（`app-C4Wb5uGH.js:2573/2577`），src 无该文件。tsc 重跑 11 错误位置与数量一致。 |
| P0-2 git 无 commit | ✅ 确认 | `git log --oneline` → `fatal: your current branch 'main' does not have any commits yet`。`git status` 工作区 84 个 src 文件全部 untracked。 |

### P1 项

| 项 | 结论 | 证据 |
|---|---|---|
| P1-1 pnpm-workspace 占位值 | ✅ 确认 | 重读 `pnpm-workspace.yaml:22-28`，7 行 `set this to true or false` 占位全部存在（electron-winstaller + 6 个 @ffmpeg-installer/*）。pnpm 11 `strictDepBuilds` 语义下重装即失败（文档推断，本地 `node_modules` 残留未复现，见「无法验证」）。 |
| P1-2 缺 setPermissionRequestHandler | ✅ 确认 | `grep -r "setPermissionRequestHandler\|session\." src/main/` → 0 匹配；`windows.ts` webPreferences 无 CSP 注入；两窗口均 `sandbox:true`（基线良好）但权限请求无兜底。 |
| P1-3 生产日志静默 | ✅ 确认 | `runtime.ts:59-60` `log/warn` 生产 no-op；`helpers.ts:11-13` `log/warn/err` 生产 no-op。`windows.ts:51` 的 `did-fail-load` 用 `console.error` 直写（未被静默，已在原报告标注）。 |
| P1-4 渲染侧 err 不可达 | ✅ 确认（与 P1-3 同源） | `helpers.ts:13` `err = isDev() ? console.error : () => {}`；`App.tsx:132/172` catch 路径生产静默。 |
| P1-5 CI 缺口 | ✅ 确认 | 重读 `ci.yml`：仅 `ubuntu-latest`，无 `pnpm build` / `test:e2e` 步骤；`node-version: 20` vs `package.json:46` `@types/node@^24` 错位。本机 DSH 沙箱 `pnpm test` 因 esbuild spawn EPERM 无法运行（工具限制，非代码缺陷）。 |
| P1-6 AudioService.destroy 残留监听器 | ✅ 确认（需细化） | `AudioService.ts:487-504` destroy 未置 `audio.oncanplaythrough / onerror` 为 null（L186/L200 赋值）。`timeupdate/ended` 是 addEventListener（L194-197 已 removeEventListener）。**细化**：单例场景（`audioStore.getAudioService`）下 destroy 后重新 `new AudioService` 才会再绑定，StrictMode 双调用不产生累积（单例只创建一次）；累积风险仅在「多次 destroy+重新 load」非单例路径。原报告影响描述略偏重，修复建议（destroy 置 null）仍成立。 |

### P2 项

| 项 | 结论 | 证据 |
|---|---|---|
| P2-1 deduplicateSongs O(n²) | ❌ **证伪，降级 P3** | 基准实测（node 模拟，最坏全重复场景）：5k 首 = 3.3ms，20k 首 = 2.2ms，50k 首 = 10ms。`DURATION_TOLERANCE_SEC=1` 容差 + 内层 `break` 提前退出使常数因子极小。**原报告「大库卡顿」估计不成立**，50k 量级仍可接受。仅 100k+ 超大规模库需分桶优化。 |
| P2-2 searchSongs 全表读 + PlayerView 未虚拟滚动 | ✅ 确认（列表部分）/ 补充 | 重读 `PlayerView.tsx:76-85` 使用 `useDeferredValue` + `searchKey` O(n) filter，设计已优化；**但列表渲染仍全量 `filteredSongs.map`**（L163-209），千首级搜索输入仍全量 DOM。`LibraryView.tsx:82-120` 与 `PlaylistView.tsx:68-107` 已落地 `computeVirtualWindow`。原报告「PlayerView 未落地虚拟滚动」成立，但需注明 `LibraryView/PlaylistView` 已落地（非全仓未落地）。 |
| P2-3 PluginManager.disable 无环检测 | ✅ 确认 | `PluginManager.ts:156-160` 递归 `disable(id)` 前未走 `_resolveDependencyOrder` 的环检测；`record.status !== ENABLED` 守卫（L153）在递归深处对环中的 B 仍为 ENABLED（B 的 onDisable 已跑但 status 尚未改），可无限递归（JS 栈溢出）。内置 Stats/Resume 无互依，当前未触发。 |
| P2-4 satisfiesVersion NaN | ✅ 确认（措辞修正） | node 实测：`~1` vs `1.9.0` → false（tPatch=NaN，`patch>=NaN` 恒 false）；`~2` vs `2.3.0` → false；`^abc`/`~abc` → false。合法 `^1`（major-only）vs `1.5.0` → true（caret 路径无 NaN 问题）；`~2.1` vs `2.1.9` → true。**tilde 省略 patch 路径恒拒**是真缺陷，caret major-only 正常。原报告「合法 range 全拒」略偏重。 |
| P2-5 PluginStorage.keys/clear 全量遍历 | ✅ 确认 | `sandbox.ts:38-56` `for (let i=0;i<localStorage.length;i++)` 每插件各扫一遍。当前 2 内置插件无感。 |
| P2-6 ResumePlugin 每秒写盘 | ✅ 确认 | `ResumePlugin.ts:44` `setInterval(_savePosition, 1000)` → `_save` → `storage.set` → `localStorage.setItem` 每秒。Electron 下 localStorage 同步落盘，长时间播放持续 I/O。 |
| P2-7 fs-watcher 无 Map 上限 | ✅ 确认 | `fs-watcher.ts:55` `pendingEvents: Map<string, Set<type>>` 无 size 上限；`MAX_EVENT_BATCH=200` 只限广播数组，不限 Map。 |
| P2-8 media-protocol Range | ✅ 确认（原报告已自降级 P3） | 重读 L80-98 边界处理正确，node 实测 `bytes=0-`/`bytes=-0`/`bytes=N-M` 全对。 |
| P2-9 inspection lastReportedAt 无上限 | ✅ 确认 | `inspection.ts:39` `Map<string, number>` 无 size cap；`_resetInspection` 仅测试调用。 |
| P2-10 queueStore shuffle prev | ✅ 确认 | `queueStore.ts:47-51` shuffle 无历史时 `playPrev` 走随机公式（与 `playNext` 同式），无回退。 |
| P2-11 useMiniAudioSync 窗口 | ✅ 确认 | `useMiniAudioSync.ts:48-63` `checkStale` 3000ms 间隔 + 5000ms 阈值，主窗口异常时最多冻结 ~8s。 |
| P2-12 SongDetailPanel 内联 style | ✅ 确认 | `SongDetailPanel.tsx` `<style>` 块含 `@keyframes`，面板重挂即累积 style 节点。 |
| P2-13 ESLint 1 error + 10 warnings | ✅ 确认 | eslint 重跑：`DynamicBackground.tsx:68` 1 error（effect 内同步 `setPrevious`/`setCurrent`）+ 10 warnings，exit code 1。原报告清单与位置全部复现。 |

### P3 项

| 项 | 结论 | 证据 |
|---|---|---|
| P3-1 minify: false | ✅ 确认 | `vite.config.ts:72` `minify: false`；`grep minif scripts/` 仅 `scripts/lib/esm-to-cjs.cjs:82` 一行（ESM→CJS 转换也 `minify: false`）。dist 产物实测可读未压缩 JS（`app-C4Wb5uGH.js` 500KB+）。注释「Let electron-builder handle minification」无对应实现。 |
| P3-2 CSP 哈希脆弱 | ✅ 确认（实测哈希当前匹配） | node crypto 实测：`index.html:20` 内联脚本 SHA-256 与 CSP `sha256-vr/DEK2jluHplUoXM6NhYfSN20EezmDMsuUnN6zCXjY=` **当前匹配**。改写测试（`var s=` → `const s =`）哈希即失配（`sha256-TaalVdC1EOzapUtdf7AXrYkwBDXDqRHBWGzNhkM9muU=`）。脆弱性属实但当前无破环。 |
| P3-3 托盘单击 | ✅ 确认 | `tray.ts:63-68` 单击 `minimize/show` 切换，与 Windows 习惯不符。 |
| P3-4 动态 import | ✅ 确认 | `ipc.ts:63-65/228-229/255` 三处 `await import('electron')` / `await import('path')` / `await import('fs')`，同文件顶部已静态 import。 |
| P3-5 openFiles 无上限 | ✅ 确认 | `open-files.ts:49` `pending = pending.concat(files)` 无 cap。 |
| P3-6 escapeHtml DOM 节点 | ✅ 确认 | `helpers.ts:52-56` 每次 `document.createElement('div')`。 |
| P3-7 Logger.get 无缓存 | ✅ 确认 | `logger.ts:21-23` `static get() { return new Logger(namespace) }` 无 Map 缓存。 |
| P3-8 onGlobalShortcut 双注册 | ✅ 确认 | `App.tsx:140/152` 同通道两次 `ipcRenderer.on`，两 handler 并存。 |
| P3-9 MAX_HISTORY=50 | ✅ 确认 | `queueStore.ts:12` 截断后 `indexFromHistory` 拿不到更早历史。 |
| P3-10 @types/node 错位 | ✅ 确认（并入 P1-5） | 同 P1-5 证据。 |
| P3-11 deduplicateSongs 分桶 | ✅ 确认（原 P2-1 降级） | 基准实测 50k 首 10ms，不构成卡顿；仅 100k+ 需优化。 |
| P3-12 README 版本对齐 | ✅ 确认 | `README.md:7-13` Electron 31 / Vite 5 / electron-builder 25 vs `package.json:52-54` Electron 44 / Vite 6.4 / electron-builder 26。 |

### 正面清单复核

| 模块 | 结论 | 证据 |
|---|---|---|
| path-auth | ✅ 确认 | realpath+relative+跨盘符 `isAbsolute` 判定（L128）正确 |
| media-protocol | ✅ 确认 | Range 边界（L80-98）经 node 实测 `bytes=0-`/`bytes=-0`/`bytes=N-M` 全对 |
| fs-watcher | ✅ 确认 | 200ms 去抖 + MAX_EVENT_BATCH=200 + `ignoreInitial` + `awaitWriteFinish` |
| inspection | ✅ 确认 | 30min + 24h 去重 + 阈值告警 + `unref()` |
| windows | ✅ 确认 | `hardenNavigation` 阻 will-navigate + 拒 window.open；双窗口 `sandbox:true` |
| open-files | ✅ 确认 | 纯函数队列，`markReady` 后 flush |
| preload | ✅ 确认 | `sendToMiniWindow` 走主进程白名单（`ipc.ts:282`）；`onAudioControl` 白名单（L296） |
| AudioService | ✅ 确认（P1-6 已指出 onerror 残留） | load token + pendingLoad + crossfade gain ramp |
| audioStore | ✅ 确认 | RAF 合并 + destroy 清 RAF |
| queueStore | ✅ 确认 | `merge` 校验 mode（L232-235）+ `indexFromHistory` for 循环 |
| libraryStore | ✅ 确认 | `runExclusiveRefresh` 互斥锁 |
| MusicLibrary | ✅ 确认 | Dexie v1→v2→v3 版本链完整（L25-41）；`upsertSongs(override)` 白名单 |
| LyricSyncEngine | ✅ 确认 | 二分查找 + 50ms 容差 |
| PluginManager | ✅ 确认（P2-3 已指出 disable 无环检测） | HOOK_TIMEOUT=3000 + `restoreEnabled` 清理 |
| sandbox | ✅ 确认 | TimerTracker counter+Map |
| StatsPlugin | ✅ 确认 | Map O(1) + 500ms 节流 + 深拷贝 |
| manifest | ✅ 确认（P2-4 已指出 NaN） | `resolveDependencies` 环检测（L64-83） |
| virtualScroll | ✅ 确认 | 不变式成立（L24-29） |
| coverUrl | ✅ 确认 | `READY_URL_RE` 覆盖 http/blob/data/local-media |
| **LazyCover** | ❌ **正面清单证伪** | `LazyCover.tsx:26` `&& el.src` 守卫仍在。node 模拟确认 `el.src` 在 `src=undefined` 时为 `''`（falsy），守卫恒 false，`setLoaded(true)` 永不触发，封面 opacity 恒 0。原报告正面清单「LazyCover 封面正常」表述有误，已移除。 |
| **libraryStore norm** | ❌ **正面清单证伪** | `grep "norm\|startsWith" libraryStore.ts` 0 匹配；`REPORT_CODE_REVIEW.md` M-3 声称的 `norm()` 归一化在恢复 src 中缺失，`handleFsChanged` 直接 `startsWith`（跨平台分隔符不一致，Windows 下 `\` vs `/` 前缀匹配失败）。原报告正面清单「libraryStore handleFsChanged 路径归一化正确」表述有误，已移除。 |
| 其余 | ✅ 确认 | SettingsView / PlayerView（列表未虚拟滚动已在 P2-2 指出）/ UnifiedPlayerBar / useMiniAudioSync / useMiniWindowDrag / index.ts / App.tsx / e2e fixture / verify-library-integrity / build-electron |

### 验证后修正清单

| 原项 | 修正 |
|---|---|
| P2-1 | 降级 P3（实测 50k 首 10ms，不构成卡顿；100k+ 再考虑分桶） |
| P2-2 | 加注：`LibraryView`/`PlaylistView` 已落地虚拟滚动，仅 PlayerView 列表未落地 |
| P2-4 | 措辞修正：tilde 省略 patch 恒拒（非「全拒」）；caret major-only 正常 |
| P1-6 | 措辞修正：累积风险仅在非单例「destroy 后重新 load」路径，StrictMode 单例场景不累积 |
| 正面清单 LazyCover | 移除（缺陷已在 P0-1 覆盖） |
| 正面清单 libraryStore norm | 移除（M-3 修复缺失已在 P0-1 覆盖） |
| P3 新增 | P3-11（deduplicateSongs 分桶，原 P2-1 降级）、P3-12（README 版本对齐） |

### 无法验证项（维持原报告第七节 8 项）

1. E2E 实跑（沙箱 esbuild spawn EPERM）
2. 音频实播（无声卡/采样）
3. 大库实压（基准测试仅静态模拟，未接真实 Dexie）
4. dist 可发行性（未实跑 `dist/electron/index.cjs`）
5. pnpm 占位值重装失败（node_modules 残留未复现）
6. `_audit/` 恢复脚本（间接佐证，未独立审查）
7. README 版本对齐（文档问题，已在 P3-12 覆盖）
8. `.gitignore` 覆盖（已加 `_audit/`，无遗漏风险）

### 验证后统计

- 30 项原发现：✅ 确认 27 / ❌ 证伪 3（P2-1 降级 P3、P2-4 措辞修正、正面清单 2 项移除）
- 正面清单 32 模块：✅ 确认 30 / ❌ 证伪 2（LazyCover / libraryStore norm）
- 新增 P3：P3-11（deduplicateSongs 分桶）、P3-12（README 版本对齐）
- 核心 P0/P1 结论全部维持，无一项被证伪
- 验证方法覆盖：代码再读（file:line 重核）+ 工具链重跑（tsc 11 错误复现 / eslint 1 error + 10 warnings 复现 / git 0 commit 复现）+ 运行时模拟（satisfiesVersion / LazyCover 守卫 / CSP 哈希 / Range 边界）+ 基准测试（deduplicateSongs 50k 首 10ms）+ dist grep 比对（5 处 API 全部复现）
