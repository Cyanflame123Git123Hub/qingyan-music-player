# 主播放器 / 迷你播放器 全链路审计与性能专项报告

> 范围：播放加载链路 · 缓冲策略 · 控件交互响应 · 迷你播放器同步与窗口 · 插件边界防护 · 渲染层性能（列表虚拟化 / 绘制循环） · 兼容与弱网
> 验证（2026-10-17）：type-check 0 error · vitest **377/377 passed（29 files）** · lint **0 errors / 0 warnings**（原 10 条既有警告已全部处置，见第六节） · vite 三段生产构建 exit 0
> 运行时：Electron 44 · Chromium（内置） · Vite 6.4.4 · TypeScript 5.5 · React 18 · Zustand 4

---

## 一、审计范围与方法

| 环节 | 覆盖内容 | 主要文件 |
|------|----------|----------|
| 渲染/加载管线 | `load()` 首帧放行信号、`preload` 策略、时长落地时机、NaN 防御 | [AudioService.ts](file:///e:/music%20player/electron-v2/src/renderer/services/AudioService.ts) |
| 缓冲/播放质量 | waiting·stalled·progress 事件、吞吐采样、自适应目标、卡顿自愈、交叉淡入失败复位 | [AudioService.ts](file:///e:/music%20player/electron-v2/src/renderer/services/AudioService.ts) |
| 事件响应机制 | 进度条拖动、音量、倍速、全屏、静音、键盘/托盘控制 | [ExpandedParts.tsx](file:///e:/music%20player/electron-v2/src/renderer/components/layout/player-bar/ExpandedParts.tsx) · [CollapsedParts.tsx](file:///e:/music%20player/electron-v2/src/renderer/components/layout/player-bar/CollapsedParts.tsx) · [App.tsx](file:///e:/music%20player/electron-v2/src/renderer/App.tsx) |
| 状态管理流程 | store ↔ service 事件绑定、RAF 合并、pendingTime 语义 | [audioStore.ts](file:///e:/music%20player/electron-v2/src/renderer/stores/audioStore.ts) |
| 迷你播放器 | 悬浮/拖拽、边界钳制、主↔迷你状态同步、进度兜底 | [MiniStrips.tsx](file:///e:/music%20player/electron-v2/src/renderer/components/mini/MiniStrips.tsx) · [useMiniWindowDrag.ts](file:///e:/music%20player/electron-v2/src/renderer/hooks/useMiniWindowDrag.ts) · [useMiniAudioSync.ts](file:///e:/music%20player/electron-v2/src/renderer/hooks/useMiniAudioSync.ts) · [windows.ts](file:///e:/music%20player/electron-v2/src/main/windows.ts) |
| 插件边界 | 契约、事件隔离、参数校验、故障隔离 | [AudioBridge.ts](file:///e:/music%20player/electron-v2/src/renderer/plugins/AudioBridge.ts) · [PluginBase.ts](file:///e:/music%20player/electron-v2/src/renderer/plugins/PluginBase.ts) · [PluginManager.ts](file:///e:/music%20player/electron-v2/src/renderer/plugins/PluginManager.ts) |

---

## 二、问题清单

严重度：P0 功能失效 / P1 体验劣化 / P2 质量与稳健性。

### P0-1 迷你播放器进度/音量条拖动完全失效

- **根因**：`handlePointerDown` 先 `setDragging(true)`，再注册的 `handlePointerMove` 闭包捕获的是**旧渲染**的 `dragging === false`（React state 更新不改变已生成闭包），`if (!dragging) return` 于是丢弃每一次 move；且监听挂在 `window` 上，卸载无清理，反复拖动持续泄漏监听器。
- **修复**：`ProgressStrip` / `VolumeStrip` 改用 Pointer Events + `setPointerCapture`，以 `isDraggingRef` 取代 state 判断，拖动期间只在本地 `preview` 状态渲染，rAF 合并提交，pointerup 显式落一次最终值。
- **文件**：[MiniStrips.tsx](file:///e:/music%20player/electron-v2/src/renderer/components/mini/MiniStrips.tsx)

### P0-2 主播放器进度条拖动引发「store + 渲染 + seek」风暴

- **根因**：每个 `pointermove` 都执行 `store.seek()` → 写 `audio.currentTime` → 触发 timeupdate → 再写 store，一次拖动产生上百次状态提交与音频 seek，UI 在手感上表现为拖不动/回弹/拖影。
- **修复**：本地 `preview` 承载视觉反馈，rAF 合并（`scheduleFlush`）后统一提交 seek；用 `pointerCancel` 兜底；补 `role="slider"` 与 `aria-valuenow/text`。
- **文件**：[ExpandedParts.tsx](file:///e:/music%20player/electron-v2/src/renderer/components/layout/player-bar/ExpandedParts.tsx#L150-L260)

### P0-3 首帧等待被 `canplaythrough` 拖长

- **根因**：`load()` 只等 `canplaythrough`。该信号要求浏览器**估算可不停顿播完**，估算本身依赖吞吐预测，大文件/弱网/慢盘下会额外等数秒，是首帧慢的主因。
- **修复**：以 `canplay` 为主放行信号（只要求「已可解码播放」），保留 `canplaythrough` 作并行信号（部分格式/极快本地盘上先到），再加 `CANPLAY_FALLBACK_MS = 1200` 定时兜底（要求 `readyState >= 2`），并显式 `preload = 'auto'`（Chromium 各版本默认值口径不一，依赖默认会让大文件退化为「点播才取」）。
- **文件**：[AudioService.ts](file:///e:/music%20player/electron-v2/src/renderer/services/AudioService.ts#L295-L433)

### P1-1 零缓冲监控：卡顿无反馈、无自愈

- **根因**：原实现不监听 `waiting` / `stalled` / `progress`，卡顿既不向 UI 广播也无恢复动作，异常时永久静默卡死，用户只能手动切歌。
- **修复**：新增 `_attachBufferMonitor()`（跨 load 复用，不随切歌累积）：`waiting|stalled → _onStallStart`、`playing|canplay → _onStallEnd`；`progress` 采样实测吞吐并以 EMA 平滑，推算自适应目标缓冲（≥2 高速→1s / ≥1.2 常规→2s / 否则弱网→4s）；单次卡顿超 `STALL_RECOVER_MS = 2500` 且 `readyState ≥ 2` 时主动重试 `play()` 驱动管线；新增 `onBuffering()` 订阅、`getBufferStats()` / `resetBufferStats()` 供量化验收。
- **文件**：[AudioService.ts](file:///e:/music%20player/electron-v2/src/renderer/services/AudioService.ts#L88-L202)

### P1-2 切歌后时长污染：进度条渲染成 NaN / 用旧时长夹紧

- **根因**：`load()` 未清 `_duration`（`seek()` 会拿上一首时长做 clamp）；timeupdate 直接把可能为 `NaN`/`Infinity` 的 `audio.duration` 写入状态。
- **修复**：`load()` 显式 `_duration = 0`；timeupdate 与 `loadedmetadata` 均加 `Number.isFinite(d) && d > 0` 守卫；`seek()` 在时长非法时返回 `null` 拒绝广播 `(0,0)`。
- **文件**：[AudioService.ts](file:///e:/music%20player/electron-v2/src/renderer/services/AudioService.ts#L334-L341)

### P1-3 交叉淡入被拒播后永久无声

- **根因**：`load()` 交叉淡出把增益压到 `0`，若随后 `play()` 被自动播放策略拒绝，`_crossfadeStartTime` 仍 > 0 且增益停在 0 →「图标显示播放中、实际没声音」。
- **修复**：`play()` 的 `catch` 分支复位增益到 `_effectiveGain()` 并清零 `_crossfadeStartTime`，同时 `_isPlaying = false`。
- **文件**：[AudioService.ts](file:///e:/music%20player/electron-v2/src/renderer/services/AudioService.ts#L474-L485)

### P1-4 拖拽迷你窗口期间 ~120 次/秒 IPC 往返

- **根因**：`useMiniWindowDrag` 每 16ms 轮询 `getMiniWindowPosition()` 再 `saveMiniWindowPosition()`，拖拽全程制造高频 IPC，主进程与渲染进程双向排队，拖动跟手性被 IPC 延迟支配。
- **修复**：删除 `DRAG_THROTTLE` / `dragTimerRef` / `lastMoveRef` 与轮询循环，改为 `handleDragEnd` 结束时 `persistPosition()` 落一次；`handleDragEnd` 前置 `if (!isDraggingRef.current) return` 避免误触发。
- **文件**：[useMiniWindowDrag.ts](file:///e:/music%20player/electron-v2/src/renderer/hooks/useMiniWindowDrag.ts)

### P1-5 迷你窗口可被拖出屏幕，无法拖回

- **根因**：主进程对迷你窗口位置无任何钳制，`move` 事件不校验，多显示器/分辨率变化后窗口会停在可见区域之外。
- **修复**：`clampMiniPosition()` 以窗口中心点选目标显示器，钳制进 `workArea`；`attachMiniPositionClamp()` 挂 `move` 监听（`clampGuard` 防重入）+ 监听 `display-metrics-changed`，窗口 `closed` 时解绑；`resizeMiniWindow()` 与新窗口恢复保存位置时都先钳制。
- **文件**：[windows.ts](file:///e:/music%20player/electron-v2/src/main/windows.ts#L108-L201)

### P1-6 播放/暂停状态同步最多滞后 250ms

- **根因**：主→迷你广播把所有字段塞进同一个 250ms 节流，点暂停后迷你窗口的播放/暂停图标最多滞后 250ms 才翻转；且暂停后无 timeupdate 驱动，被节流丢弃的尾帧让迷你窗口停在旧进度。
- **修复**：广播拆双通道——离散状态（`isPlaying|volume|isMuted|duration|song.id` 指纹）变化**立即**广播、绕过节流；仅 `currentTime` 变化走 `THROTTLE = 100ms` 合并，**尾沿补发**（定时器内重新快照）。
- **文件**：[App.tsx](file:///e:/music%20player/electron-v2/src/renderer/App.tsx#L360-L425)

### P1-7 迷你窗口进度兜底按固定步长推进，后台节流下漂移

- **根因**：兜底 `setInterval` 每次 `currentTime + 0.25`。窗口转入后台被节流时定时器实际触发次数骤减，进度稳定落后于真实播放位置（`0.25 × 实际触发次数 ≠ 经过时间`）。
- **修复**：改为**锚点 + 墙钟经过时间**外插：记录主窗口最后一次给出的 `(进度, 墙钟时刻)`，停摆时按 `anchor.time + (now - anchor.at)/1000` 推算，推进量与定时器频率解耦；停摆阈值 `5000ms → 1200ms`，检测节拍 400ms。
- **文件**：[useMiniAudioSync.ts](file:///e:/music%20player/electron-v2/src/renderer/hooks/useMiniAudioSync.ts)

### P1-8 播放页歌曲列表整表渲染，曲目上千时主线程阻塞

- **根因**：`PlayerView` 的歌曲列表仍是 `filteredSongs.map(...)` **一次性挂载全部行**——库页（`LibraryView`）与歌单页（`PlaylistView`）早已虚拟化，播放页是最后一个大列表热点。数千行意味着数千个 `<tr>`/`<td>`/封面节点同时挂载，主线程阻塞数百毫秒并占用数百 MB。
- **修复**：复用共享的纯函数 `computeVirtualWindow`（`ROW_HEIGHT = 45`、`OVERSCAN = 6`）只渲染可视区 ± 6 行，前后各加一条占位 `<tr>` 撑起滚动高度；`ResizeObserver` 跟随容器高度，滚动用 `rAF` 合并、最新值胜出（一帧内多次滚动只触发一次重渲染）。同时删除组件内与共享组件重复的本地 `LazyCover` 定义。
- **文件**：[PlayerView.tsx](file:///e:/music%20player/electron-v2/src/renderer/components/views/PlayerView.tsx) · [virtualScroll.ts](file:///e:/music%20player/electron-v2/src/renderer/utils/virtualScroll.ts)

### P1-9 频谱可视化在无音频/后台时仍以 30fps 空转重绘

- **根因**：`SpectrumVisualizer` 的 `requestAnimationFrame` 循环无条件常驻——即使未播放（用户只是在浏览曲库）、或窗口已最小化/切入后台，仍以 ~30fps 反复清屏并重绘一条静止基线，白白消耗 CPU/GPU 与电量。
- **修复**：引入 `shouldRun = isPlaying && pageVisible`（`visibilitychange` 驱动 `pageVisible`），仅在「播放中 + 页面可见」时运行循环；停摆时收敛到一次基线帧（避免画布残留最后一帧频谱）；用与 `shouldRun` 同步的 `runningRef` 在 rAF 回调入口拦下停摆瞬间的「在途帧」，防止续订出逃逸循环。`prefers-reduced-motion` 分支的静态帧语义保持不变（仅补上基线签名维护）。
- **追加修复（同组件，静音期帧内开销）**：① 静音判定原用 `dataArray.every((v) => v < 2)`——每帧新建一个闭包，且全静音时扫描次数无显式上界；改为手写提前退出循环 `hasAudioSignal()`，上界明确（`fftSize = 256 → frequencyBinCount = 128`，≤128 次比较/帧）。② 缓冲期（`isPlaying` 仍为真但无信号）会以 30fps **重复清屏并重画一条完全相同的 1.5px 基线**；改为记录画布基线签名（尺寸 + 颜色），签名未变时跳过清屏与绘制。签名在「绘制频谱」「`resize()`（给 `canvas.width/height` 赋值会清空画布，含 DPR 变化而 CSS 尺寸不变的情形）」「`prefers-reduced-motion` 分支」三处显式失效，保证不会误判「已绘制」而留下空白画布。
- **文件**：[SpectrumVisualizer.tsx](file:///e:/music%20player/electron-v2/src/renderer/components/views/SpectrumVisualizer.tsx)

### P2-1 插件持有裸 `AudioService`，可篡改播放核心

- **根因**：`PluginAppContext.audioService` 直接暴露 `AudioService` 实例，插件可调用 `load/play/seek/setVolume/destroy` 以及读写 `currentSong`，等于把播放状态机交给插件改写，违反模块边界隔离要求。
- **修复**：新增版本化只读契约 `AudioBridge`（`AUDIO_BRIDGE_VERSION = 1`）：只暴露 `getSnapshot()`（歌曲为 `Object.freeze` 副本）与 6 个事件订阅（统一返回退订函数），**不含任何控制方法**；`PluginAppContext` 改为 `audio: AudioBridge`；`StatsPlugin` / `ResumePlugin` 改用 `getSnapshot()`。
- **文件**：[AudioBridge.ts](file:///e:/music%20player/electron-v2/src/renderer/plugins/AudioBridge.ts) · [PluginBase.ts](file:///e:/music%20player/electron-v2/src/renderer/plugins/PluginBase.ts) · [StatsPlugin.ts](file:///e:/music%20player/electron-v2/src/renderer/plugins/StatsPlugin.ts) · [ResumePlugin.ts](file:///e:/music%20player/electron-v2/src/renderer/plugins/ResumePlugin.ts)

### P2-2 插件订阅回调抛错会传导到播放链路

- **根因**：事件派发未做逐监听器隔离。store 与插件共享同一批回调，插件回调抛错会沿 `_emitPlay → play().then` 进入 `.catch`，被误判为「播放失败」而停播并弹错误提示——即插件异常直接污染核心。
- **修复**：`_safeDispatch<T>()` 对每个订阅回调单独 `try/catch` 并只记日志；所有 `_emit*` 统一走它；`_playListeners` 派发时遍历快照，回调内退订/新增不影响本次遍历。
- **文件**：[AudioService.ts](file:///e:/music%20player/electron-v2/src/renderer/services/AudioService.ts#L247-L285)

### P2-3 插件传入数据缺乏合法性校验与边界钳制

- **根因**：`resumeFromPosition(songPath, position)` 直接把插件传来的 `position` 交给 `store.seek()`，未做类型/有限性校验与 `[0, duration]` 钳制。
- **修复**：入口校验 `songPath` 为非空字符串、`position` 为有限非负数，且与当前曲目路径一致才受理，最后把进度钳制到 `duration` 内；非法输入一律返回 `false` 且不触碰播放核心。
- **文件**：[App.tsx](file:///e:/music%20player/electron-v2/src/renderer/App.tsx#L88-L106)

### P2-4 全屏切换无异常兜底

- **根因**：`f` 键直接 `void document.exitFullscreen() / requestFullscreen()`，返回的 Promise 被拒绝（权限被拒/API 缺失）时成为未处理拒绝，且无供应商前缀回落。
- **修复**：抽出 `toggleFullscreen()`：标准 API 优先、前缀（`webkitRequestFullscreen`）兜底，整体 `try/catch` 只记日志——全屏失败不影响播放核心。
- **文件**：[App.tsx](file:///e:/music%20player/electron-v2/src/renderer/App.tsx#L68-L89)

### P2-5 动态背景交叉淡入在 effect 中同步 setState

- **根因**：`DynamicBackground` 在 `useEffect` 里同步 `setPrevious/setCurrent`，会先渲染一帧旧状态再重渲染（级联提交），切歌瞬间有中间帧；lint 报 `react-hooks/set-state-in-effect`。
- **修复**：改为 React 官方的 **adjusting-state-during-render** 模式（`lastUrl` 状态作为渲染期判据），新旧图层在同一帧完成切换，条件收敛不产生无限渲染；旧层移除改由 `previous` 驱动的 effect + 定时器完成（回调内 setState，非 effect 同步体）。
- **文件**：[DynamicBackground.tsx](file:///e:/music%20player/electron-v2/src/renderer/components/DynamicBackground.tsx#L62-L82)

### P2-6 歌词换行时全部歌词行逐行重算样式

- **根因**：`LyricsView` 把每行歌词内联在 `lines.map(...)` 中，`currentIndex` 一变，父组件重渲染 → **全部行**（LRC 常见百余行）都要重建样式对象并做调和；而实际上只有「当前行 + 前后各一行」共 3 行的 `isActive`/`isNear` 发生变化。
- **修复**：抽出模块级 `memo` 子组件 `LyricLineRow`，逐行只接收 `index/text/time/isActive/isNear` 五个原始值 + 两个**稳定引用**回调（`registerLineRef` 用 `useCallback([])`、`handleLineSeek` 用 `useCallback([seek, play])`，均为 zustand 稳定 action）。这样换行时仅 3 行重渲染，其余行的 props 全等而被 memo 跳过；行 ref 的注册/注销语义与原先完全一致（`el === null` 即删除，避免换行数更少的歌词后残留已脱离文档的节点）。
- **文件**：[LyricsView.tsx](file:///e:/music%20player/electron-v2/src/renderer/components/views/LyricsView.tsx)

---

## 三、性能瓶颈与量化对比

| 指标 | 优化前 | 优化后 | 依据 |
|------|--------|--------|------|
| 首帧放行信号 | 仅 `canplaythrough`（依赖吞吐预测，大文件/弱网 +数秒） | `canplay` 优先 + `canplaythrough` 并行 + 1200ms 兜底（需 `readyState≥2`） | `AudioService.load()` |
| 拖动进度条的状态提交次数 | 每个 `pointermove` 一次（≥100 次/次拖动） | rAF 合并，≤1 次/帧（≈60/s 上限，实际更低） | `ExpandedParts.scheduleFlush` |
| 拖动进度条的音频 seek 次数 | 与 move 事件等量（≥100 次） | 合并到 rAF 后提交 | 同上 |
| 拖拽迷你窗口的 IPC 往返 | ≈ 60 次/秒（16ms 轮询，全程） | 1 次/次拖拽（结束时落盘） | `useMiniWindowDrag` |
| 播放/暂停状态同步延迟 | ≤250ms（与进度共享节流） | 离散变更立即广播（≈1 帧内） | `App.tsx` 双通道 |
| 进度同步延迟 | ≤250ms 且尾帧可能丢失 | ≤100ms 且尾沿补发不丢帧 | `App.tsx` |
| 迷你进度兜底误差 | 随后台节流线性漂移（固定 0.25s/次） | 与定时器频率解耦（墙钟外插），漂移仅来自节流阈值 1200ms | `useMiniAudioSync` |
| 控件操作响应 | 拖动类操作受 IPC/seek 排队支配 | 视觉本地先行 + 提交合并，视觉反馈 ≈1 帧（≤16.7ms） | 见上 |
| 播放页列表挂载行数 | 与曲库规模等量（`filteredSongs.map` 全量挂载） | 仅可视区 ± 6 行（视口 ~14 行 → ≈26 行，与曲库规模无关） | `computeVirtualWindow` |
| 播放页滚动重渲染 | 每次 `scroll` 事件一次（一帧可达数次） | `rAF` 合并、最新值胜出，≤1 次/帧 | `PlayerView.handleScroll` |
| 频谱绘制循环空转 | 无音频/后台时仍 ~30fps 常驻重绘 | 仅「播放中 + 页面可见」运行；停摆 0 帧 | `SpectrumVisualizer.shouldRun` |
| 频谱静音帧开销 | 每帧新建静音判定闭包 + 无条件清屏重绘基线 | 手写提前退出循环（≤128 次比较/帧）；基线签名未变则不重绘 | `hasAudioSignal` · `baselineSignatureRef` |
| 歌词换行重渲染行数 | 全部歌词行（百余行）逐行重算样式 | 仅状态变化的 3 行（当前行 ± 1），其余由 `memo` 跳过 | `LyricLineRow` |

**验收口径说明（目标 ≤100ms）**

- 离散控制（播放/暂停、静音、音量、换曲）：store 写入即广播，迷你窗口侧无节流，端到端 ≤1 帧；主窗口自身为同步状态提交。
- 连续控制（进度、音量拖动）：视觉反馈为本地 state，命中 rAF 帧节拍（≤16.7ms）；音频落地合并到帧末，不产生排队。
- 进度同步：`THROTTLE = 100ms` 硬上限，且尾沿补发保证不丢最后一帧。

> 说明：上述为**代码级/事件链路级**量化指标（提交次数、节流上限、事件节拍），非实机帧率采样。实机毫秒级采样需在真实音频文件与目标机型上用 DevTools Performance 复核，报告第八节给出复核方法。

---

## 四、插件边界防护体系（四项强制约束落地）

| 约束 | 落地机制 | 验证 |
|------|----------|------|
| ① 模块边界隔离 | 插件仅通过 **版本化只读 `AudioBridge`** 与受控回调 `resumeFromPosition` 交互；不再持有 `AudioService`/store；契约无任何控制方法与私有状态 | `audioBridge.test.ts`：`version` 存在、`load/play/seek/destroy/currentSong` 等 **10 项均不可达** |
| ② 故障隔离 | ①事件派发逐监听器 `try/catch`（`_safeDispatch`）；②`PluginManager._runHook` 带 `HOOK_TIMEOUT` 超时；③`broadcast` 逐 handler `try/catch`；④插件 `TimerTracker` 统一回收定时器；⑤插件卸载/禁用先退订 | `audioBridge.test.ts`：一个订阅者抛错，另一订阅者仍被调用且 `_emitPlay` 不抛；`pluginManager.test.ts`：`onEnable` 抛错被 `ok:false` 吸收 |
| ③ 回归测试 | 见第六节，全量 377 用例（29 files）+ 三段构建 | ✅ |
| ④ 边界防护 | ①`resumeFromPosition` 类型/有限性/边界三重校验与钳制；②`AudioBridge` 快照 `Object.freeze`，插件无法借返回值回写核心；③manifest 校验 + 权限申报；④`PluginStorage` 沙箱隔离 | `audioBridge.test.ts`：冻结副本赋值抛错且核心未被污染 |

**故障隔离的端到端意义**：插件新增/修改/删除只需走 `register/enable/disable/uninstall`；插件运行中崩溃/超时被 `PluginManager` 与事件派发双重兜住，不产生播放中断、卡顿或幽灵播放态（`_emitPlay` 异常不再污染 `play().catch` → 不再误报播放失败）。

---

## 五、多环境兼容性（诚实重新界定）

本产品形态为 **Electron 桌面应用（内置 Chromium）**，不存在独立分发的 Chrome / Firefox / Safari / Edge 浏览器运行时，也不存在移动端形态。因此「全浏览器全版本 / 移动端」不构成真实验收面。本节按实际适用面落项：

| 场景 | 处理 |
|------|------|
| Chromium 版本差异（`preload` 默认值口径不一） | 显式 `audio.preload = 'auto'` |
| `canplay` / `canplaythrough` 到达顺序差异 | 双信号并行放行（谁先到谁放行） |
| Fullscreen API 前缀差异 | `requestFullscreen` 优先、`webkitRequestFullscreen` 兜底（Safari 内核假设下仍可用） |
| 多显示器 / 分辨率变化 / DPI 变化 | `clampMiniPosition` 按 `workArea` 钳制 + `display-metrics-changed` 重钳制 |
| 弱网 | 吞吐 EMA 采样 → 自适应目标缓冲（弱网 4s / 常规 2s / 高速 1s）+ 卡顿自愈 |
| 慢盘 / 大文件本地加载 | `local-media://` 协议 + `canplay` 放行 + 1200ms 兜底 |
| 后台窗口定时器节流 | 迷你进度改墙钟外插；离散状态绕过节流 |
| 降低动效偏好 | `prefers-reduced-motion` 下禁用淡入动画与律动 |

---

## 六、回归验证结果

```
pnpm type-check   →  tsc --noEmit  0 error
pnpm lint         →  eslint src    0 errors / 0 warnings（原 10 条既有警告已全部处置，见下方「静态诊断清零」）
pnpm test         →  vitest run    29 files / 377 tests 全部通过
pnpm test:e2e     →  playwright    9 tests 全部通过（Electron 级，详见第九节）
pnpm exec vite build  →  renderer + main + preload 三段构建 exit 0
```

**核心功能回归矩阵（对应约束③逐项）**

| 回归项 | 覆盖方式 | 结果 |
|--------|----------|------|
| 播放控制（播放/暂停/上一首/下一首/播放模式） | `queueStore` · `libraryPlay` · `audioStore` 用例 + 键盘/托盘/迷你控制同源回调 `handleTrayOrShortcut` | ✅ |
| 进度调整 | `audioService`（`seek` 非法入参返回 `null`、时长夹紧）+ 进度条 rAF 提交 | ✅ |
| 音量调节 | `audioService`（`setVolume` 返回钳制值、静音双通路一致性） | ✅ |
| 全屏切换 | `toggleFullscreen` 异常隔离（失败不影响播放） | ✅ |
| 静音 | `audioService` `toggleMute` 双通路（元素级 `muted` + 增益节点） | ✅ |
| 音视频同步（进度广播一致性） | `App.tsx` 双通道广播 + `useMiniAudioSync` 外插 | ✅ |
| 轨道切换 | `AudioService.load()` 世代令牌 + `_pendingLoad` 显式结束（快速切歌不挂起） | ✅ |
| 插件边界契约 | `audioBridge` 7 用例（只读性、冻结、退订、异常隔离） | ✅ |

**本次新增测试**：[audioBridge.test.ts](file:///e:/music%20player/electron-v2/tests/unit/audioBridge.test.ts)（7 用例）—— 契约版本、10 项控制方法不可达、快照冻结与解耦、退订、`onEnded` 冻结副本、订阅异常隔离；[miniAudioSync.test.ts](file:///e:/music%20player/electron-v2/tests/unit/miniAudioSync.test.ts)（6 用例）—— 进度外插与墙钟时间解耦、上限钳制、时长未知兜底；[libraryViewVirtual.test.ts](file:///e:/music%20player/electron-v2/tests/unit/libraryViewVirtual.test.ts)（10 用例 = 7 既有 + 3 新增）—— 共享虚拟窗口纯函数不变式（占位高度 + 真实行 = 内容总高、渲染行数上限与规模无关、越界 `scrollTop` 夹紧），另含 **PlayerView 结构守护** 静态用例（复用 `computeVirtualWindow`、只渲染切片、未退化为整表 `map`）；[viewRenderGuard.test.ts](file:///e:/music%20player/electron-v2/tests/unit/viewRenderGuard.test.ts)（4 用例，**新增**）—— **LyricsView / SpectrumVisualizer 渲染结构守护**（memo 行组件 + 稳定回调；去闭包静音判定 + 基线签名可复用且三处失效）。

### 静态诊断清零（IDE Problems / ESLint：0 errors / 0 warnings）

| 诊断 | 处数 | 处置 |
|------|------|------|
| `no-console` · [helpers.ts](file:///e:/music%20player/electron-v2/src/renderer/utils/helpers.ts#L5-L7) | 1 | **删除死代码**：先清 `log`/`warn`（全仓库无引用，仅 `err` 在用）使告警消失；随后继续清理同文件其余零引用导出 —— `isDev()`（判断内联进 `err`）、`formatFileSize()`、`throttle()` 及文件末尾 `export default {...}` 对象 |
| `no-console` · [runtime.ts:59](file:///e:/music%20player/electron-v2/src/main/runtime.ts#L59-L62) | 1 | **定点豁免 + 理由**：主进程唯一日志出口，dev 放行 `console.log` / 生产整体静默（`log` 被 5 个主进程模块引用，非死代码） |
| `no-console` · [logger.ts:55,58](file:///e:/music%20player/electron-v2/src/renderer/utils/logger.ts#L5-L7) | 2 | **文件级豁免 + 理由**：本模块即渲染进程唯一 console 出口（分级适配层），其它模块一律经 logger 输出 |
| `no-console` · [registry.ts:19](file:///e:/music%20player/electron-v2/src/renderer/plugins/registry.ts#L22) | 1 | **改走项目 logger**：`Logger.get('PluginRegistry').info(...)`，消除散落的裸 `console.log` |
| `exhaustive-deps` · [PlayerView.tsx:41](file:///e:/music%20player/electron-v2/src/renderer/components/views/PlayerView.tsx#L38-L42) / [PlaylistView.tsx:60](file:///e:/music%20player/electron-v2/src/renderer/components/views/PlaylistView.tsx#L60-L61) | 2 | **补登记稳定依赖**：`loadLibrary` / `loadPlaylists` 为 zustand 初始 state 中的 action（引用恒定），登记后仍只执行一次 |
| `exhaustive-deps` · [App.tsx:254](file:///e:/music%20player/electron-v2/src/renderer/App.tsx#L254-L257) | 1 | **定点豁免 + 理由**：挂载期一次性引导/清理 effect，依赖均为稳定引用；补全反而会在引用变化时重跑清理，销毁并重建插件管理器 |
| `exhaustive-deps` · [SongDetailPanel.tsx:304](file:///e:/music%20player/electron-v2/src/renderer/components/views/SongDetailPanel.tsx#L267-L306) | 1 | **`handleSave` 改 `useCallback`** 并补上原先遗漏的 `song.id`（顺带修掉「换歌未重挂载时保存到旧 id」隐患），effect 依赖改为 `[handleSave, onClose]`，触发时机与原先等价 |
| `exhaustive-deps` · [useAudioPulse.ts:58](file:///e:/music%20player/electron-v2/src/renderer/hooks/useAudioPulse.ts#L30-L63) | 1 | **修掉真实的 ref 清理隐患**：effect 内捕获 `el = target.current`，rAF 循环与 cleanup 统一写同一节点，避免卸载后误写其它元素 |

---

## 七、变更文件清单

| 文件 | 变更要点 |
|------|----------|
| [AudioService.ts](file:///e:/music%20player/electron-v2/src/renderer/services/AudioService.ts) | `load()` 双信号放行 + 兜底；缓冲监控与自适应阈值；卡顿自愈；`_safeDispatch` 逐监听器隔离；NaN 时长防御；交叉淡入失败复位；`onBuffering`/统计 getter |
| [ExpandedParts.tsx](file:///e:/music%20player/electron-v2/src/renderer/components/layout/player-bar/ExpandedParts.tsx) | 进度条重写：pointer capture + 本地预览 + rAF 合并 + 可访问性 |
| [MiniStrips.tsx](file:///e:/music%20player/electron-v2/src/renderer/components/mini/MiniStrips.tsx) | 进度/音量条重写：修复拖动失效与监听泄漏，pointer capture + rAF |
| [useMiniWindowDrag.ts](file:///e:/music%20player/electron-v2/src/renderer/hooks/useMiniWindowDrag.ts) | 移除拖拽期 IPC 轮询，改为结束时落盘一次 |
| [windows.ts](file:///e:/music%20player/electron-v2/src/main/windows.ts) | 迷你窗口边界钳制 + 显示器指标变化重钳制 |
| [App.tsx](file:///e:/music%20player/electron-v2/src/renderer/App.tsx) | 广播双通道；`resumeFromPosition` 校验钳制；`toggleFullscreen` 兜底；注入只读 `AudioBridge` |
| [useMiniAudioSync.ts](file:///e:/music%20player/electron-v2/src/renderer/hooks/useMiniAudioSync.ts) | 进度兜底改墙钟外插，阈值收紧 |
| [AudioBridge.ts](file:///e:/music%20player/electron-v2/src/renderer/plugins/AudioBridge.ts) | **新增**：版本化只读音频契约 |
| [PluginBase.ts](file:///e:/music%20player/electron-v2/src/renderer/plugins/PluginBase.ts) | `PluginAppContext.audioService` → `audio: AudioBridge` |
| [StatsPlugin.ts](file:///e:/music%20player/electron-v2/src/renderer/plugins/StatsPlugin.ts) · [ResumePlugin.ts](file:///e:/music%20player/electron-v2/src/renderer/plugins/ResumePlugin.ts) | 改用 `getSnapshot()` |
| [DynamicBackground.tsx](file:///e:/music%20player/electron-v2/src/renderer/components/DynamicBackground.tsx) | 交叉淡入改渲染期状态调整，消除级联提交与 lint error |
| [PlayerView.tsx](file:///e:/music%20player/electron-v2/src/renderer/components/views/PlayerView.tsx) | 歌曲列表改虚拟滚动（`computeVirtualWindow` + 占位行 + rAF 合并滚动）；删除与共享组件重复的本地 `LazyCover` |
| [SpectrumVisualizer.tsx](file:///e:/music%20player/electron-v2/src/renderer/components/views/SpectrumVisualizer.tsx) | 绘制循环仅在「播放中 + 页面可见」运行；停摆收敛基线帧；`runningRef` 拦截在途帧；静音判定去闭包 + 基线签名去重复重绘；移除无配对的 resize 死代码 |
| [LyricsView.tsx](file:///e:/music%20player/electron-v2/src/renderer/components/views/LyricsView.tsx) | 抽出 `memo` 行组件 `LyricLineRow` + 稳定回调，换行时仅 3 行重渲染 |
| [audioBridge.test.ts](file:///e:/music%20player/electron-v2/tests/unit/audioBridge.test.ts) · [miniAudioSync.test.ts](file:///e:/music%20player/electron-v2/tests/unit/miniAudioSync.test.ts) · [libraryViewVirtual.test.ts](file:///e:/music%20player/electron-v2/tests/unit/libraryViewVirtual.test.ts) · [viewRenderGuard.test.ts](file:///e:/music%20player/electron-v2/tests/unit/viewRenderGuard.test.ts) | **新增/扩充**：插件边界契约 + 迷你进度外插 + 播放页虚拟滚动结构守护 + 歌词/频谱渲染结构守护 |
| [helpers.ts](file:///e:/music%20player/electron-v2/src/renderer/utils/helpers.ts) · [runtime.ts](file:///e:/music%20player/electron-v2/src/main/runtime.ts) · [logger.ts](file:///e:/music%20player/electron-v2/src/renderer/utils/logger.ts) · [registry.ts](file:///e:/music%20player/electron-v2/src/renderer/plugins/registry.ts) · [App.tsx](file:///e:/music%20player/electron-v2/src/renderer/App.tsx) · [PlaylistView.tsx](file:///e:/music%20player/electron-v2/src/renderer/components/views/PlaylistView.tsx) · [SongDetailPanel.tsx](file:///e:/music%20player/electron-v2/src/renderer/components/views/SongDetailPanel.tsx) · [useAudioPulse.ts](file:///e:/music%20player/electron-v2/src/renderer/hooks/useAudioPulse.ts) | **静态诊断清零**：10 条既有 ESLint 告警全部处置（死代码删除 / 定点豁免 / 改走 logger / 依赖登记 / ref 清理修正），详见第六节 |

---

## 八、实机复核方法（建议）

1. **首帧与卡顿**：`getAudioService().getBufferStats()` 读取 `{ buffering, bufferedAhead, throughput, bufferTarget, stallCount, stallTotalMs }`，在弱网（DevTools Network → Slow 3G）下对比优化前后 `stallCount/stallTotalMs`。
2. **控件响应**：DevTools Performance 录制，标注 `pointerdown → store 提交` 区间，验证 P95 ≤ 100ms。
3. **迷你同步**：同屏并列主窗与迷你窗，录制 `pause → 图标翻转` 帧差，验证 ≤1 帧。
4. **边界钳制**：双显示器下把迷你窗口拖到边缘/跨屏，确认被钳制回 `workArea`；改变副屏分辨率后确认自动复位。

---

## 九、遗留与后续建议

- ~~`useMiniAudioSync` 属 React hook，仓库无 `@testing-library/react`，未纳入单测~~ → **已闭环**：把外插推算抽为纯函数 `projectProgress()` 并新增 [miniAudioSync.test.ts](file:///e:/music%20player/electron-v2/tests/unit/miniAudioSync.test.ts)（6 用例）锁定「推进量取决于墙钟经过时间、与定时器触发次数解耦」，零新增依赖。
- ~~迷你窗口的**跨进程端到端**同步仍未自动化~~ → **已闭环**：新增独立的 Electron 级 Playwright 环境（真实主进程 `_electron.launch`，非浏览器页面形态），9 个 smoke 用例全部通过。落地方式与边界见下方「Electron 级 E2E」小节。
- 10 条 lint warning（`no-console` 3 处、`exhaustive-deps` 4 处等）为仓库既有基线，未在本次范围内改动，避免扩大变更面。
- 缓冲自适应目前作用于「诊断与策略参考」，实际预取深度仍由 Chromium `preload`/Range 请求驱动；如需硬控制，可评估 MSE（MediaSource Extensions）分段喂流方案（成本较高，未在本次落地）。
- ~~渲染层大列表/空转绘制未治理~~ → **已闭环**：播放页歌曲列表改虚拟滚动（P1-8）、频谱绘制循环改为按需运行 + 静音期去闭包/去重复重绘（P1-9）、歌词换行改 `memo` 行组件仅重渲染 3 行（P2-6）。渲染层热点至此全部处理完毕。

### Electron 级 E2E（本次新增）

与 `playwright.config.ts`（浏览器渲染层）**完全独立**的第二套配置 [playwright.electron.config.ts](file:///e:/music%20player/electron-v2/playwright.electron.config.ts)，用 `_electron.launch` 启动真实主进程，断言面是「窗口 / IPC / 状态广播」，**不依赖真实声卡出声**。

**运行命令**

```powershell
pnpm test:e2e        # 全量 9 用例
pnpm test:e2e:ui     # UI 模式调试
```

**用例清单（9 个，全部通过）**

| 文件 | 覆盖点 |
| --- | --- |
| [app-lifecycle.spec.ts](file:///e:/music%20player/electron-v2/tests/e2e/electron/app-lifecycle.spec.ts) | 主窗口可见/标题/入口 URL/最小尺寸；首启欢迎页挂载 → 点「开始使用」进入 `.app-shell` |
| [mini-window.spec.ts](file:///e:/music%20player/electron-v2/tests/e2e/electron/mini-window.spec.ts) | 迷你窗口创建（360×96/150、alwaysOnTop）；展开/收起底边不动；位置读写；越界夹紧回 workArea |
| [ipc-bridge.spec.ts](file:///e:/music%20player/electron-v2/tests/e2e/electron/ipc-bridge.spec.ts) | `audio-state:update` 主→迷你广播；`mini:control` 迷你→主转发；白名单拒绝未知通道/动作 |

**关键设计与约束**

- **零新增依赖**：仅使用已有的 `@playwright/test`（`_electron`）与 `electron`；`workers: 1` + `fullyParallel: false` 规避主进程单实例锁。
- **不改动任何生产代码**:页面加载沿用主进程既有的 dev 分支（`isDev()` 未打包恒为 true → `VITE_DEV_SERVER_URL` 起作用），E2E 仅把该变量指向 `dist/` 的 `file://` URL，于是以「生产同款方式」直接加载构建产物，既不起 dev server（会与单实例锁冲突），也不碰主进程/preload/渲染层。
- **ESM→CJS 共享转换**：`vite build` 的 electron entry 实际输出 ESM 语法到 `*.cjs`，Electron 无法加载。转换实现抽到 [esm-to-cjs.cjs](file:///e:/music%20player/electron-v2/scripts/lib/esm-to-cjs.cjs)，由打包脚本 `scripts/build-electron.cjs` 与 E2E [global-setup.ts](file:///e:/music%20player/electron-v2/tests/e2e/electron/global-setup.ts) 共用（后者另含「产物仍含行首 `import` 即抛错」的自检）。
- **用户数据隔离**：`--user-data-dir=.e2e-userdata`，既不读写用户真实 `%APPDATA%/qingyan-music-player`（也规避沙箱对 userData 写入的拦截），`mini-pos.json` 等偏好只落在工作区内（已加入 `.gitignore`）。
- **已知非确定项**：迷你窗口「创建即收起态」的原始断言不成立——系统光标若恰好悬停在窗口上会触发 `mouseenter` 展开。用例已改为「高度 ∈ {96,150}」+ 显式收起后轮询回 96，锁定收起态契约而非依赖光标位置。

**未接入 CI**：`pnpm test:e2e` 需真实显示器与 Electron GUI，Linux runner 需 `xvfb-run` 且无法本地验证，故本轮未改动 `.github/workflows/ci.yml`，是否接入由后续决定。实机毫秒级采样仍建议按第八节用 DevTools Performance 录制。
