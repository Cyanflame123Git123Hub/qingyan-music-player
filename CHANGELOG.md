# 更新日志

本项目所有显著变更均记录于此文件。

格式基于 [Keep a Changelog](https://keepachangelog.com/zh-CN/)，版本号遵循 [宽松语义化版本](https://semver.org/lang/zh-CN/)
（`X.Y.Z` 核心 + 可选 `-prerelease` 后缀，如 `2.0.0-alpha`）。

> 版本单一真源：`package.json` 的 `version` 字段。发布辅助：`pnpm release ...`（见 `scripts/release.cjs`）；
> 一致性校验：`pnpm verify:version`。

---

## [Unreleased]

---

## [2.5.0] - 2026-12-23

### Added
- 版本基线 2.5.0：按更新后的改进计划推进 libmpv 播放引擎升级（P0）与发布可信门禁
- **mpv 播放层**：独立 mpv 进程（JSON IPC）承接解码与输出，EQ 关闭真旁路，WASAPI 独占失败自动回退共享；`IAudioService` 双引擎契约并保留旧 Web Audio 回退开关
- **实时频谱**：独立 ffmpeg PCM 解码支路 + 主进程 128 频点帧，可视化与桌面背景消费真实频谱，关闭时零开销
- **随包运行时与合规**：mpv / ffmpeg 二进制与 GPL/LGPL 许可随安装包分发（`extraResources` + 构建期验收），三平台路径解析与暂存脚本

---

## [2.4.0] - 2026-12-23

### Added
- **歌词卡记录页**：歌词页新增「歌词卡」分段，记录每次生成的金句卡片（只存元数据），
  可重新预览、再次保存为图片或删除记录。
- **金句分析**：金句挑选由固定取前几行改为情感 / 意象打分，并在卡片弹窗展示分析结论；
  分析不出显著金句时随机抽句（Fisher-Yates），不再固定取开头几行。
- **歌词卡动图**：复用可视化效果逐帧渲染，纯前端 GIF89a 编码 2 秒循环 GIF（零第三方依赖，
  默认 400px / 6³ 调色板量化），静态卡与动图卡共用同一套排版与配色。
- **听歌日记编辑**：支持新建 / 编辑（标题、感想、心情标签、最多 6 张压缩插图、
  最多 10 首嵌入歌曲），并新增日记详情弹窗（查看 / 编辑 / 删除）。
- **歌曲详情与全量标签分析**：音乐库行「详情」打开只读详情；分析走主进程分段读取
  （头 2MB + 尾 128KB），覆盖大 ID3v2、ID3v1 / APEv2 与后置 moov 的 M4A，
  展示规范字段、全部原始 / 自定义标签与容器技术信息，支持标签回填、多封面与播放统计。
- **品牌全链路自定义**：构建期 `--app-name` / 预设图标注入（窗口标题、页面标题、托盘
  与安装包品牌保持一致），主题页支持一键恢复内置图标。
- **智能歌单**：歌单页新增「智能歌单」——复用 8 维筛选 + 排序 + 上限，内容从曲库实时派生
  （不存 songIds，无失效引用）；新建入口提供规则编辑器与实时命中预览，侧栏标记「自动 · N 首」。

### Changed
- **底部播放栏布局重构**：播放键在任意窗宽下恒定居中；按钮尺寸 / 悬停 / 键盘焦点统一；
  进度条常驻拖拽手柄并支持键盘快进（←/→ 5s、Home/End）；音量滑杆可收缩、窄窗自动收起；
  均衡器面板贴合按钮弹出（含 Esc 关闭与窗口缩放收起）。
- **弹窗可读性**：统一改用不透明模态表面 `--modal-surface` 与加深遮罩 `--modal-scrim`，
  杜绝底层可视化文字穿透；`Modal` 组件默认样式同步收敛。
- **歌单解析统一**：手动 / 智能歌单统一经 `resolvePlaylistSongs` 解析（智能歌单按 rule 派生），
  旧数据无 `rule` 字段自动归为手动歌单，零迁移。

### Fixed
- 修复部分弹窗背景引用未定义颜色令牌（`--bg-panel` / `--glass`）导致面板底色缺失、
  内容透出的问题（歌词卡预览 / 歌词编辑器 / 可视化帮助 / 歌词库表头）。

### Tests
- 对齐 11 项过期单测（mock 缺导出、事件夹具缺 `sender`、7→10 效果预期、纯文本歌词兜底等），
  修复 2 项 lint 错误（`require` 规则、渲染期写 ref）；全量单测转绿，播放 / 歌词 / 关于页
  等关键 E2E 通过。
- 单测文件合并重组（按主题归并为 `plugins` / `contractsAndVersion` / `governanceCore` /
  `realtimeSync` / `smartPlaylist` 等），当前 55 个文件 / 774 个用例全通过。

---

## [2.3.0] - 2026-12-22

### Added
- **可视化 10 种效果**：新增「经典频谱柱 / 镜像波形 / 圆环频谱」三种重建引擎，与 7 种 FX
  特效注册表统一管理；可视化页新增「设置聚合」（经典频谱列密度可调）与「可视化帮助」弹窗。
- **歌词多格式**：同名 `.lrc` / `.txt` 多变体自动探测；纯文本歌词（无时间戳）兜底逐行展示。
- **歌词金句卡片**：从当前歌词启发式挑句，生成 1080×1080 分享卡片，背景可选任一可视化效果。
- **安装向导品牌侧栏位图**：安装 / 卸载向导定制视觉。

### Changed
- 歌曲信息编辑后检索键（`searchKey`）自动重算，迷你窗口同歌元数据即时刷新。
- 品牌名称 / 图标变更后广播 `branding:changed`，页面内标题栏等展示点被动即时刷新。
- 搜索与筛选结合：音乐库页新增搜索框（与 8 维筛选 AND），统一 `matchSongQuery` 口径；
  `Ctrl+K` 改为聚焦当前页可见搜索框（不再仅限播放页）。

---

## [2.2.0-alpha] - 2026-12-21

### Added
- **歌曲倒计时时钟**：可视化 `clock` 模式移除粒子拼字，改为彩色大字直接绘制——
  播放中显示当前歌曲剩余时间（`mm:ss` / `h:mm:ss`），无播放时显示系统时间；
  逐字色相随时间流动并带辉光，字号随画布自适应，任意尺寸下保持清晰。
- **音乐库「定位正在播放」**：新增悬浮定位按钮（目标行不在可视窗口时显示，点击平滑滚动
  并居中）；当前歌曲所在行高亮、左侧强调条，行内播放键同步播放/暂停状态并显示声波动画。
- **音乐日历月视图**：按 `diaryStore.calendarEvents` 聚合听歌 / 日记发布 / 设置修改事件，
  每日显示事件圆点；点击日期弹出居中模态展示当日记录，无记录时给出引导提示。
- **数据治理（governance）**：新增服务层（auditLog / cleanupEngine / cleanupHost / config /
  realtime / scheduler / triggers / versioning）与 `governanceStore`，设置页新增治理面板。
- **实时配置**：新增主进程 `realtime-config` 模块，支持配置变更实时下发。
- **桌面背景 / 沉浸式频谱**：新增独立桌面背景窗口与可视化沉浸覆盖层。
- **封面图库增强**：支持按歌名/歌手筛选进入单曲封面管理、应用为歌曲封面；
  图库数据加载改为 SWR 缓存。
- **构建双门禁**：新增 `verify-dist`（出包前）与 `verify-asar`（出包后）可视化链路验收。

### Changed
- **关闭主窗口改为隐藏到后台**：不再销毁渲染进程，音频继续播放；完整退出走托盘「退出」，
  标题栏提示同步更新为「关闭到后台（继续播放）」。
- **减少动态效果改为应用内开关**：移除系统 `prefers-reduced-motion` 的强制降级，
  改由设置页「减少动态效果」控制（`html[data-reduce-motion]`），覆盖频谱降频、背景轮播、
  音频律动与全局动画；默认值仍跟随系统偏好，可随时手动切换并持久化。
- **可视化页画布去重**：开启「频谱作为任意页面背景」时自动隐藏本页大画布，
  避免同屏重复渲染两份相同效果；诊断块支持折叠与持久关闭。
- **代码签名策略**：构建脚本检测 `CSC_LINK` / `WIN_CSC_LINK` / Azure 凭据后自动启用签名，
  未配置时明确提示产物为未签名版本。

### Fixed
- 修复 `LibraryView` 与 `ManageGalleryPanel` 在 effect 内同步 `setState` 触发的级联渲染
  （`react-hooks/set-state-in-effect`），分别改为派生状态与宏任务延迟。

### Tests
- 新增歌曲倒计时、减少动态效果开关、库列表排序等静态守护断言。
- 新增 `test:baseline` 基线测试与 E2E `data-realtime` 实时链路用例。

---

## [2.1.0-alpha] - 2026-12-19

### Added
- **封面图库**：新增「封面图库」导航页——网格查看/管理 `covers` 目录全部封面
  （`cover:list` 列举、`cover:delete` 删除、`cover:rename` 行内改名）；封面文件基名
  ↔ 歌曲标题同名归一化**自动关联**（songId 直配优先）；下拉选择歌曲**手动关联**
  （`cover:associate` 复制为目标歌曲封面并清理旧副本）；「只看未关联」筛选与图库直传
  （`cover:upload`，基名保留原名供同名自动匹配）。
- **封面图库 ↔ 动态背景联动**：关联/删除封面时同步刷新歌曲 `cover` 引用；目标歌曲
  正在播放时同步更新 `audioStore.currentSong`，播放中的动态背景即刻换肤/回落主题。
- **可视化菜单**：新增「可视化」导航页——大画布实时预览 + 柱状频谱/波形曲线/圆形辐射
  三种效果卡片切换（持久化 `spectrumMode`），与播放页顶部频谱、迷你窗口全局共享。
- **应用品牌自定义（安装后）**：设置页新增「应用品牌」区——自定义应用名与图标
  （`.ico/.png`，主进程持久化到 `userData/branding.json`，图标复制保管防失效）；
  即时生效于标题栏、托盘 tooltip/图标、任务栏图标；桌面 + 开始菜单快捷方式经
  `shell.writeShortcutLink` 同步更新，改名自动清理旧名称快捷方式（移入回收站）；
  恢复默认时同步还原。新增 `branding:get/set/reset` IPC 与 `src/main/branding.ts`。
- **应用品牌自定义（安装前）**：`build-electron.cjs` 支持 `--app-name="名称"`
  与 `--app-icon=x.ico` 构建参数，经 `--config.productName/--config.icon` 注入本次
  构建（不改 package.json），产出的安装器即以自定义名称与图标安装。
- **播放页双栏统计面板**：左栏「最近 7 天播放」（按最后播放时间降序）、右栏
  「播放次数（7 天累计）」（**可手动升序/降序切换**），各显示 10 首，点击即播；
  数据源为日记每日记录，新增每歌 `playCount` / `lastPlayedAt` 字段（旧数据按 1 兜底）。

### Fixed
- **封面无法显示/更换（真实根因，E2E 复现证实）**：`index.html` / `mini.html` 的 CSP
  `img-src` 未包含 `local-media:`，封面经 `<img>` 与 CSS `background-image` 加载时被
  CSP 全量拦截（音频因 `media-src` 含该协议正常，掩盖了问题）——表现为「上传成功落盘
  但封面永不显示（naturalWidth=0）」。两处 CSP 补齐 `local-media:` 后修复；新增
  `tests/e2e/electron/cover-upload.spec.ts` 端到端守卫（真实 IPC + 落盘 + 解码 +
  跨格式更换清理旧副本 + 持久化回显）。
- **封面上传失败静默**：`song:save-cover` 被拒（越权/非白名单格式/超 20MB）时，
  歌曲详情面板现在弹出错误 Toast，不再静默返回。
- **底部播放栏折叠/展开按钮位置错乱**：按钮原以 `position:absolute` 悬浮于卡片
  右缘（折叠态贴底/展开态贴顶），压在音量控件上；改为内联到控件行末尾、双态垂直居中
  （同步修正 E2E 定位选择器）。
- **多格式封面链路加固（含回归测试）**：白名单补 svg 拒绝守卫用例
  （`tests/unit/inferCoverPath.test.ts` 修复 `as unknown` 类型断言）。

### Changed
- **设置页重排**：容器放宽至 1040px 双栏网格；长区块（外观/播放设置/数据治理/数据维护）
  独占整行，短区块（音乐文件夹/均衡器/插件/关于/应用品牌）双栏并排。
- **标题栏应用名动态化**：从 `app:get-info` 读取品牌名（自定义优先），移除硬编码。

> 注：electron-builder 26.15.3 卸载器构建在本机环境必败（NSIS 桩执行写临时文件失败），
> 已以 `pnpm patch` 持久补丁改走 `UninstallerReader` 纯二进制解析（见
> `patches/app-builder-lib@26.15.3.patch`），NSIS 安装包得以正常产出。

### 版本管理工具链（自 2.0.0-alpha 起累积，随本版一并发布）
- 渲染层版本显示去硬编码；`scripts/lib/version.cjs` 版本纯函数（含单测）；
  `scripts/release.cjs` CLI（bump/set/tag/release，默认仅本地打标签）；
  `scripts/verify-version.cjs` 单一真源校验（`pnpm verify:version`）；
  构建产物内嵌版本（vite `define` 注入 `__APP_VERSION__`）；`.github/workflows/release.yml`。

---

## [2.0.0-alpha] - 2026-12-18

> 首个版本基线于 2026-10-19 建立（`7d14a81`）。本节汇总 alpha 期全部显著变更。

### Added
- **歌词页全库管理**：未播放态展示所有歌曲歌词列表，支持按名称搜索、「仅看缺失」筛选、
  同名 `.lrc` 自动关联、手动关联 `.lrc/.txt`、模态编辑器编辑保存（经 `lyric:write` 落盘）。
- **系统图标统一设计**：同源造型、尺寸分级（`logo.svg` / `logo-sm.svg`），托盘 / favicon / PWA 同源。
- **便携版 / 便携目录构建**：`build:portable` / `build:dir` npm 脚本，固化输出路径（`build-portable` / `build-latest`）。
- **构建签名**：`sign-build.cjs` / `prepare-wincodesign.cjs` / `pre-extract-winsign.ps1` 代码签名流程；
  无证书时自动降级为未签名。
- **数据治理**：实时同步配置、清理规则、保留期与审计回滚（governance 模块）。

### Fixed
- **迷你播放器切换无反应**：确立主进程为窗口状态权威源，`toggle / close / 托盘 / 销毁`
  全路径经 `broadcastMiniWindowState` 广播；渲染层启动问询 + 订阅纠正；
  `miniWindowVisible` 退出持久化（`persist.merge` 强制归零）。
- **可视化频谱静止**：`analyser` 旁路到 `gainNode` 上游（EQ 出口），静音 / 零音量时仍可见。
- **迷你窗口边缘灰带**：`mini.html` 透明背景被 `index.css` 涂实——内联 `!important` 透明修复。
- **迷你窗口阴影截断**：三态阴影全压进 20px 透明边距。
- **迷你窗口光标卡 grabbing**：拖拽失焦收尾双保险。
- **全局稳定性**：主进程 `uncaughtException` / `unhandledRejection` 兜底、窗口销毁竞态
  （`safeSend`）、插件沙箱定时器隔离、`tray:set-playing` 纯 try/catch。
- **迷你窗口入口兜底**：`mini.tsx` 补全局 `error` / `unhandledrejection`。
- **歌曲时长 0:00 自愈**：启动后对 `duration ≤ 0` 歌曲回填探测。
- **静态质量**：ESLint 清零 error，既有产品缺陷（播放队列 / 进度条可访问性 / 越界夹紧）修复。

### Changed
- 迷你播放器全面重构（定位 / 交互 / 健壮性 / 性能 / 可访问性）。
- E2E 音频夹具改为程序化重建（`prepareMusicFiles`），不再入库二进制资产。

### 基线（2026-10-19，`7d14a81`）
- 首个版本基线：事故恢复 src + P0/P1 修复。
- governance 模块：实时配置、基线测试、构建签名策略优化。

---

## 历史版本

更早的变更散落于 git 历史（`git log`），自 `7d14a81`（首个版本基线）起逐步沉淀至本文件。

<!-- 模板：
## [X.Y.Z] - YYYY-MM-DD
### Added / Changed / Fixed / Removed / Deprecated
- ...
-->
