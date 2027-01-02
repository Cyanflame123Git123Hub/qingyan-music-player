# 更新日志

本项目所有显著变更均记录于此文件。

格式基于 [Keep a Changelog](https://keepachangelog.com/zh-CN/)，版本号遵循 [宽松语义化版本](https://semver.org/lang/zh-CN/)
（`X.Y.Z` 核心 + 可选 `-prerelease` 后缀，如 `2.0.0-alpha`）。

> 版本号单一真源：`package.json` 的 `version` 字段。发布辅助：`pnpm release ...`（见 `scripts/release.cjs`）；
> 一致性校验：`pnpm verify:version`。
>
> 版本记录同步：本文件为仓库完整更新日志；应用内「关于 → 版本记录」渲染 `src/shared/changelog.ts`，发版时须逐条同步。
> 提交反查：标签发布后在对应版本条目下补注发布提交短哈希（链接指向完整哈希）；未发版改动记在 `[Unreleased]`。

---

## [Unreleased]

---

## [2.5.35] - 2027-01-02

### Added
- 音乐文件夹支持拖曳添加：把文件夹从系统文件管理器拖到「设置 → 音乐文件夹」或音乐库设置面板的文件夹区，预检通过后进入确认条，点击「确认授权」才持久授权并扫描（拖入本身不授权，沿用一次性令牌模型）；直接拖入音频文件则导入曲库，所在目录仅本次会话授权（可立即读标签与播放，不写持久白名单）

### Improved
- 艺术家主页左右分栏调换：锁定艺术家小列表移至右侧、主页详情在左，窄窗换行后小列表仍靠右

### Fixed
- 修复一次拖入多个文件夹时只取第 1 个确认、但一次性令牌被最后一个目录覆盖导致点击「确认授权」必然失败：只对第 1 个可添加目录预检并签令牌，其余给提示
- 修复拖入音频文件导入后无法读取标签 / 播放：主进程新增 fs:prepare-dropped-audio-files 逐项校验（绝对路径 + 音频扩展名 + 真实文件）并对所在目录做会话级授权；被拒文件不导入并提示原因
- 修复导入文件后渲染层调用 authorizeDirectory 误消费拖入目录确认条令牌：移除导入后的持久授权尝试，目录授权只走「确认授权」与系统入口会话授权两条路径

---

## [2.5.34] - 2027-01-02

### Improved
- FLAC 标签 / 封面 / 头部读取统一按 metadata block 头逐块 seek：标签与封面不再受 16KB / 2MB / 4MB 读取上限截断，歌曲详情「全量标签分析」与扫描入库同口径（VORBIS_COMMENT 排在大 PADDING / PICTURE 之后也能完整解析）；截断补读由主进程按块拼装兜底

### Fixed
- 修复在播队列「下一首播放」插队后在播列表不更新、不支持鼠标右键的问题：在播列表新增插队区（展示正在播放与等待插队曲、支持右键菜单与移出），标签计数包含插队数；修正插队曲在播时原队列高亮错位，以及显式离开插队曲后「上一首」无法回溯
- 修复 ID3v2 前缀 FLAC 被误识别（格式 / 标签 / 时长）、VORBIS_COMMENT 排在 2MB 之外丢失、超过 4MB 的大封面读不到；封面读取「预算不足 / 截断」不再写空标记（负缓存），文件补齐后可自动重试
- 修复多值 ARTIST / 流派合并把含逗号的单一名称拆坏（如 "Earth, Wind & Fire" 被拆成 "Earth; Wind & Fire"）：改数组层累积去重合并
- 修复发行日期入库类型不一致（ID3 TDRC/TDRL、FLAC DATE/DATERELEASED 为 ISO 字符串而曲库字段为时间戳）：入库时统一归一化，发行时间筛选与详情页日期控件恢复正常
- 修复 FLAC STREAMINFO 总采样数越过 2^31 时码率被算成负数（有符号位移）
- 修复截断的 FLAC 元数据块吞半截标签（长度越界即停止，不产出不完整字段）

---

## [2.5.33] - 2027-01-01

### Added
- 音频格式白名单扩容（14 → 25 种）：新增 m4b / aif / aifc / oga / wv / tak / tta / mpc / caf / ac3 / dts，扫描入库、文件关联、库筛选、无损智能歌单同步支持；曲库筛选浮层由 `AUDIO_EXTS` 派生（不再硬编码）
- 内嵌封面提取与落盘缓存：ID3v2 APIC / FLAC PICTURE / MP4 covr / APEv2 Cover Art / WMA WM/Picture，按 songId 落盘 `userData/covers/embedded/`（mtime 缓存 + 空标记），曲库封面链路为「同名图片 > 目录封面 > 内嵌封面」
- CUE 分轨支持：扫描 / 导入解析 `.cue`（UTF-8 BOM / UTF-16 / GB18030，多 FILE），生成虚拟曲目（cueStartSec / cueEndSec），播放自动定位分轨区间、进度条按分轨时长映射、到达分轨终点自动切下一曲；旧引擎同口径支持
- 标签解析补齐：WMA（ASF Content / Extended Description）、MKA（EBML Info / Tags）、WAV（RIFF LIST/INFO）、DFF（DSDIFF）标签与封面；纯头部时长估算新增 FLAC / AIFF / DSF / DFF；mpv 时长兜底探测（并发 4、超时 kill，WMA / APE / DSF / DFF / MKA / ALAC 等 Chromium 无法解码的容器）
- mpv 时长探测缓存：按「路径 + mtime」键控并持久化到 `userData/mpv-duration-cache.json`，曲库补时长与 CUE 末轨时长展开共用，命中不再启动短命 mpv 进程，跨扫描 / 跨重启零重复探测；文件被修改后 mtime 失配自动重探
- 歌词视频音轨改用随包 mpv 解码导出（48kHz 立体声 PCM，30s / 16MB 上限），Chromium 解不动的格式不再导致歌词视频无声
- 旧 Web Audio 引擎格式守卫：WMA / APE / DSD(.dsf/.dff) / MKA / WV / AIFF 等 Chromium 解不了的格式在加载前 fail-fast，弹出「切换 mpv 引擎」引导提示（不再白读几百 MB 文件字节后才报不可读的解码错误）；设置页在旧引擎下同步列出受限格式

### Improved
- mpv 引擎跨淡出实装：设置中的跨淡出时长此前在 mpv 引擎下仅记录不生效，现以「曲尾淡出 + 曲头淡入」音量包络实现——按播放位置驱动、暂停自然冻结、seek 后按新位置重算、步进节流 IPC；包络只缩放期望音量写 mpv（desiredVolume 与 UI 音量条不变，崩溃重启重放的仍是用户期望音量），迷你窗 / 桌面窗只读广播端不重复下发；过短曲目（时长 ≤ 2×淡出时长）自动跳过包络
- mpv 启动参数显式声明 `--gapless-audio=weak`，为播放列表自动续播（真 gapless）预留语义
- 头部读取上限 16KB → 2MB（按 ID3v2 tagSize 自动扩展）并容忍截断逐帧解析，修复大封面 MP3 标签整包丢失；歌曲详情与扫描口径统一
- WASAPI 独占回退提示可操作化：回退消息说明常见原因（DSD 解码后的 352.8kHz 等超高采样率）与规避方式（固定输出采样率后重试）；独占开启且输出采样率「跟随源」时，设置页提前提示 DSD 高采样率的独占失败风险与回退行为
- 时长兜底链路两级化：纯头部估算 → mpv 探测，未知时长末轨在 CUE 展开时换算

### Fixed
- 修复 MP4 ilst `data` atom 边界判断差 4 字节导致标题 / 歌手解成字面量 "data"，及 64 位 largesize atom 游标错误
- 修复 APEv2 解析两处致命缺陷（fourCC 长度不符导致整段失效、footer tagSize 偏移错误且重复扣除）
- 修复 CUE 文件在扫描结果中被计为 skipped、文件监听误报

---

## [2.5.32] - 2026-12-31

### Changed
- 发布工作流三平台构建改为独立 job 并行执行：抽出可复用的单平台构建工作流 `release-build-platform.yml`，Windows / Linux / macOS 各自独立 Runner 并行构建并配置独立超时（win/linux 45 分钟、macOS 60 分钟），可单独重跑失败平台；三端全部完成后才进入发布作业

### Fixed
- E2E 测试与产品演化同步：歌单批量添加断言改用 `AddSongsModal` 弹窗流（内联快加栏已被搜索多选弹窗替代）、「重新扫描」入口移至「设置 → 音乐文件夹」、迷你窗口 seek 拖拽前恢复展开态几何（消除 3s 自动收起导致的过期包围盒）；win-unpacked 生产回归修复打包 exe 名（`MusicPlayer.exe`，品牌与系统层分离）与冷启动窗口竞态，断言现代化为「频谱背景层」口径（背景模式默认开启时页内画布 0×0 属设计态）并补真实播放频谱断言，此前该用例因 exe 名不匹配恒跳过

---

## [2.5.31] - 2026-12-30

### Added
- 听歌日记「记录—回顾」闭环：日记页新增回顾筛选栏，点击心情标签只看同心情日记（再次点击或点日记卡上的心情标签可切换 / 取消），「按曲目」下拉可同时查看嵌入该曲的日记与听过该曲的日期，并展示日记篇数与听过天数；无匹配时给出清除筛选入口
- 音乐日历升级为收听热力图：按当日累计收听时长分 4 档热力底色（不足 15 分钟 / 15–45 分钟 / 45–90 分钟 / 90 分钟以上）并附「收听热力」图例；点击任意日期弹出当日回顾，含收听时长与次数、可播放的当日曲目、当日日记入口（直接打开日记详情）与完整动态列表
- 插件机制补齐：插件实例状态与管理器状态实时同步（`status` / `error`），生命周期钩子 3 秒超时隔离；加载前校验依赖缺失与版本范围、循环依赖拒绝加载并记 ERROR；跨插件事件总线可互通（广播送达该事件的全部订阅者，单个回调异常隔离）；新增 `PluginContext` 按 `manifest.permissions` 裁剪上下文（未声明 `read:audio` 拒绝音频桥、未声明 `control:audio` 拒绝续播定位）；`configSchema` 提供默认值回落与类型校验；新增宿主事件桥广播播放 / 队列 / 曲库 / 设置 / 听歌日记变化
- 新增插件开发者文档 `docs/developer/plugins.md`：清单规范、权限、生命周期、上下文与只读音频桥、事件总线、配置管理、沙盒、测试与排查清单
- 设置 → 插件新增 `configSchema` 驱动的参数表单（数值项支持 min/max/step，失焦或回车提交并 clamp）、健康汇总（已启用 / 未启用 / 异常计数）、非核心插件「移除（二次确认）」与已移除内置插件「重新安装」入口
- 随包插件自动发现：`registry.ts` 改用 `import.meta.glob('./*Plugin.ts')` 发现 `plugins/` 下所有 `BasePlugin` 子类，不再硬编码插件清单；新增插件文件自动出现在设置页并可启停 / 移除 / 重装（受 CSP 与信任模型约束，运行期仍不加载外部 JS 插件包）
- 新增插件设置面板真实 DOM 交互测试 `tests/unit/pluginSettingsPanel.test.ts`（数值配置失焦 clamp / 回车提交、启停中间态、移除二次确认与取消、重新安装并自动启用、核心插件不可移除）与 UI hooks 真实 DOM 测试 `tests/unit/pluginUiHooks.test.ts`（`usePluginEvent` 订阅 / 卸载退订、`usePlayStatsVersion` 统计变化触发重渲染）
- UI 实时响应插件与统计变化：新增 `usePluginEvent`（`ui` 身份订阅插件事件，`VisualizerBackground` 消费 `plugin:configChanged` 实时应用频谱参数）与 `usePlayStatsVersion`（播放页统计卡 / 个人中心 / 艺人中心 / 歌曲详情在播放结束、重置、治理清理后自动刷新）
- 插件配置 / 数据导出导入：设置 → 插件新增「导出插件数据 / 导入插件数据」入口，把各已注册插件的配置与沙盒存储打包为 JSON（`qy-plugin-data`，不包含可执行代码）；导入前整包校验（格式 / 版本 / 插件 id / 重复 id / 保留键 / 嵌套深度），合并写入时同名键以导入值为准、本地独有键保留，配置按 `configSchema` 校验并 clamp、广播 `plugin:configChanged`，未安装插件跳过并提示，核心统计存储导入后同步内存态；主进程新增 `plugin:export-data` 保存对话框通道；补充 `pluginDataTransfer.test.ts`、面板 DOM 与 IPC 测试

### Improved
- 设置 → 插件列表展示每个插件的功能描述与已声明权限（中文说明）
- `ResumePlugin` / `SpectrumBackgroundPlugin` 不再直接依赖 `settingsStore` / `uiStore`，统一经插件上下文读取宿主能力
- 插件权限表只保留已落地执行点的 `read:audio` / `control:audio`，移除未实现的预留权限声明；`ResumePlugin` 移除无调用方的 `checkResume` / `clearPosition` 死 API 与失效配置项，`resumePlayback` 补齐「启用续播」开关校验
- 播放统计收回核心：新增 `services/playStats` 负责计数与持久化（沿用 `plugin:stats.stats` 数据与治理规则），艺人中心 / 歌曲详情 / 播放统计面板 / 智能歌单「最近播放」/ 日记成长迁移改读核心服务，不再受插件开关影响；`StatsPlugin` 退化为展示薄壳并标记 `core: true`
- 设置 → 插件：核心插件显示「核心」徽标且复选框不可停用，切换失败时回显原因；插件清单移除无宿主消费方的 `capabilities` 声明与 `isBackgroundActive` 死 API
- 频谱背景实时响应插件启停与配置变化：停用 `spectrum-background` 后背景层立即移除，此前开关形同虚设
- 数据治理清理 / 快照回滚播放统计后自动重载核心统计服务内存态，避免清理结果被旧内存写回
- 插件开发者文档补充信任模型：插件与宿主同进程同上下文，沙盒仅提供误用防护而非安全边界；插件边界守护扩展为自动扫描 `plugins/` 下全部非宿主胶水文件，禁止运行期直接依赖 `stores/` / `services/` / `hooks/`（核心统计服务白名单除外）
- 事件总线增加来源与事件类型校验：仅宿主或 `manifest.emits` 已声明的插件可广播，未知事件 / 未注册来源 / 未声明事件直接丢弃并记录警告；`PluginAppContext.$pluginManager` 按插件身份绑定（忽略传入的 sourceId / pluginId），杜绝经上下文伪造宿主或其他插件来源；`SpectrumBackgroundPlugin` 不再重复订阅音频与广播（权限收敛为空），相关状态由宿主事件桥统一提供
- 沙盒 `createElement` 对 `a` 强制 `rel="noopener noreferrer"` + `target="_blank"`，对 `img` 设置 `no-referrer` + 懒加载，并通过协议白名单拒绝 `javascript:` / `data:` / `file:` / `blob:` 等地址
- 插件恢复与销毁加入生命周期代际令牌：`restoreEnabled()` / `destroy()` 递增代际，进行中的 `load` / `enable` 在 `await` 后检查并中止；取消时即使注册表已清空也会对晚到的成功 `onEnable` 调用 `onDisable` 回收副作用，避免 StrictMode 双挂载时恢复流程在销毁后继续启用已销毁实例或泄漏外部订阅
- 核心插件（`core: true`）在启动恢复时始终启用，不依赖历史启用白名单，修复首次安装 / 升级后播放统计停在「未启用」且不可勾选的问题；`install()` 返回 `{ ok, installed, enabled, error? }`，设置页将“已安装但启用失败”与“安装失败”区分提示
- 插件存储 `PluginStorage` 增加按前缀的惰性键索引，`keys()` / `clear()` 不再每次遍历整个 localStorage，并在 `keys()` 时自动裁剪被外部删除的失效条目；绕过 API 直接写入的 `plugin:*` 键可通过 `syncPluginStorageKey` 登记、直接删除后通过 `forgetPluginStorageKey` 取消登记（数据治理回滚与清理已接入），`clear()` 在卸载时做一次全前缀兜底扫描
- 频谱背景合并 `onStateChange` 与 `plugin:configChanged` 双通道更新：配置同值时按全字段浅比较复用旧对象引用，React 跳过第二次真实重渲染（未来 configSchema 新增字段无需改比较逻辑）
- 启动引导拆分：3 条使用帮助提示独立为进入应用后的首层小窗（勾选「关闭此提示不再显示此页」后可在「帮助 → 使用教程」重新开启），欢迎页仅保留问候语与「开始使用」
- 问候页开关收口到个人中心：移除设置页「通用」与欢迎页的「启动时显示欢迎页」开关，统一在「个人中心 → 用户档案」以「启动时展示问候语（欢迎页）」开启或关闭；用户档案进入即展示已保存信息与问候语预览，点「档案设置」进入编辑表单
- 封面图库「全部」不再平铺全部卡片：默认进入动态画册（大图轮播 + 底部窗口化缩略图带），支持淡入淡出 / 滑动切换 / 缩放推进三种 CSS 转场特效与 1/3/5/8s 轮播速度，可经「返回管理」切回网格管理；网格与缩略图带改用主进程 `nativeImage` 内存 LRU 生成的 256px 缩略图，父级共享歌曲索引消除每卡重复建 Map，解决多封面时页面卡顿
- 可视化与个性主题分区整理：可视化页加高预览画布（`clamp(260px, 48vh, 520px)`），原「重新打开画布渲染层诊断」页尾入口改为页头「诊断」按钮并与「帮助」并列，点击弹窗查看画布渲染层诊断；「把可视化作为任意页面背景」与「全屏沉浸模式」从可视化页移至「个性主题 → 显示设置」（与「背景与动效」中重复的同义开关合并去重）；字体大小移入「主题外观」，原「字体与显示」更名为「显示设置」
- 桌面背景插件开关下新增「桌面背景效果」下拉（10 种效果按 FX 特效 / 经典频谱分组），与「可视化」页共用同一持久化设置，可就地切换壁纸层效果
- 可视化页画布去除重复角标与提示：不再在画布内叠加「已暂停」「当前效果名」徽章、首次使用提示与 hover 标题（播放状态由页头状态徽章表达、当前效果由下方效果卡片「使用中」表达）；画布保持纯效果渲染，仍支持单击光束爆炸与双击切换效果；同步清理无用的 `spectrumHintDismissed` / `canvasDiagDismissed` 持久化状态
- 个性主题「显示设置」布局统一：从可视化页移入的「把可视化作为任意页面背景」「全屏沉浸模式」改为与其它显示项一致的开关行（同字号 / 颜色 / 勾选框），移除独立强调卡片与右侧勾叉图标，并用细分隔线与上方显示项分组

### Fixed
- 修复桌面背景插件设置后只显示一个效果、无法切换（关闭再开启仍不生效）：镜像窗口此前只在创建时水合一次持久化状态，主窗口切换效果不会传到已存在的壁纸层；现镜像窗口监听 `qingyan-ui` / `qingyan-settings` 的 storage 变更，实时同步效果模式、频谱柱数、强调色与减少动态效果，只读存储保证不回写
- 音乐日历当日回顾弹窗的关闭 / 打开日记延迟定时器在卸载时清理并防重入，热力图例改为与实际一致（仅展示 1–4 级热力色块，去掉热力格不会绘制的「听歌」圆点并补齐「其他」事件）
- 插件评估审核修复：保留事件总线来源标识 `host` / `ui` 不可作为插件 id（`validateManifest` / 数据导入校验拒绝，修复 id 为 `host` 时绕过 `manifest.emits` 校验及 id 为 `ui` 时清理订阅误删界面监听）；`services/playStats` 直写 `plugin:stats.stats` 后补登记存储索引，修复先导出插件数据再写入统计时导出漏掉统计的问题；超时钩子晚到执行回收：停用 / 失败 / 取消关闭定时器追踪、卸载 / 销毁关闭沙盒（`sandbox.close()`），阻止迟到的异步钩子重新注册定时器或写回孤立数据，再次启用时重新打开；`onDisable` 钩子失败时 `disable()` 返回失败原因、设置页异常徽标改为「异常」；`setContextFactory` 热替换上下文时回收旧上下文的音频桥订阅；全量备份面板与迁移文档明确提示插件配置 / 数据需通过「设置 → 插件」单独导出导入
- 沙箱审核修复：停用 / 启用失败 / 加载失败 / 生命周期取消路径统一回收插件运行期资源（沙盒定时器、事件总线订阅与经上下文建立的音频桥订阅），此前仅 uninstall / destroy 清理定时器，已停用插件在 `onDisable` 漏清或抛错时仍会在后台持续运行并响应事件；卸载由管理器无条件兜底 `storage.clear()`，即使 `onUninstall` 漏清 / 抛错 / 超时也不残留 `plugin:{id}.*` 数据
- `isSafeElementUrl` 相对路径守卫加固：拒绝控制字符与反斜杠，修复 `/\evil.com`、`/\t/evil.com` 等看似相对路径的地址被浏览器解析为协议相对外链的绕过
- 定时器回调返回 Promise 时的 rejection 现在显式捕获并记录（不再产生 unhandled rejection）；`PluginStorage.set` 对 `undefined` / 函数 / `Symbol` 等不可 JSON 序列化的值跳过写入并清理旧键（不再写入 `"undefined"` 损坏条目），`remove / keys / clear` 统一捕获 localStorage 异常
- 插件事件总线此前只回调「来源插件」自身的订阅者，其他插件订阅同一事件收不到广播
- 插件生命周期钩子超时后原 Promise 永久挂起，且超时定时器未清除会产生未处理的 Promise 拒绝
- 音乐日历热力格在浅色主题下高等级日期文字对比不足（白字压在半透明强调色上），悬停改为外描边以保持热力色与文字可读
- 插件系统销毁时会把「已启用插件」白名单写成空数组，且 `restoreEnabled()` 只读内存白名单：开发期 StrictMode 双挂载 / 刷新后插件（断点续播、统计等）全部不再启用。现销毁不再改写白名单，恢复前重新读取持久化数据
- 自动续播 hook 改为每次歌曲加载完成时动态查找当前启用的 `resume` 插件实例：修复设置页移除「断点续播」后旧实例仍触发自动续播、以及启动时已移除 / 运行期重装 resume 无法接入 hook（自动续播失效直到重启）的问题；`ResumePlugin.onUninstall` 同步清空内存中的续播位置作为双保险
- 全新安装时频谱背景默认生效：首次启动无插件启用状态（`plugin_manager_state`）时默认启用 `spectrum-background` 插件，与「把可视化作为任意页面背景」默认开启对齐；已有状态（含用户主动停用或已卸载）仍完全尊重用户选择。修复可视化频谱构建版回归用例在全新环境下等待「频谱背景」画布超时

---

## [2.5.30] - 2026-12-29

### Added
- 专辑列表页：侧栏新增「专辑」入口，按歌曲专辑字段聚合专辑封面墙（专辑名 / 首数 / 封面），点卡片进入专辑详情，内嵌该专辑歌曲列表并复用虚拟滚动与「更多」菜单；无专辑信息的歌曲归「未知专辑」桶
- 版权管理与签约管理：歌曲详情新增「版权与签约」卡片，编辑面板支持增删改版权记录（管理机构 / 登记号 / 证书文件 / 在线链接 / 纯文本声明 / 生效日期 / 备注）与签约合同（平台 / 起止日期 / 自动续约 / 合同编号 / 合同文件 / 备注）；附件（图片 + PDF）存本地附件目录、删歌时级联回收；合同状态自动区分生效中 / 即将到期 / 已过期 / 长期有效
- 侵权取证记录：编辑面板支持登记外部平台侵权证据（平台 / 证据链接 / 备注 / 截图或 PDF 附件 / 处理状态），点「登记」即时保存、附件随登记入库，删除记录或歌曲时一并回收附件；歌曲详情页只读展示取证记录与状态
- 签约到期提醒：启动及曲库变动时扫描签约合同，临期 / 过期在主窗口顶部横幅提示（可关闭，本会话不再重显），点「查看」直达命中歌曲详情；提前天数可在设置中调整（1–90 天，默认 7 天）
- 更新提醒独立开关：设置「基本设置 → 通用」新增「更新提醒」（默认关闭），开启时及每次启动检查一次新版本，发现后在主窗口顶部横幅提示（可关闭，点「查看」到关于页）；仅提醒不下载不安装，与自动更新相互独立（下载完成后的重启安装横幅不受该开关影响），关闭不影响关于页手动「检查更新」
- 歌词金句卡片支持封面背景：新增「用封面做背景」开关，与「用可视化效果做背景」可同时开启，按封面底图 → 可视化半透明叠加 → 压暗蒙层 / 阅读带三层合成，并提供可视化叠加强度滑块（15%–100%）；封面异步预加载并写入卡片记录，图库预览按同参数重绘，无封面时自动回落渐变
- 发行信息：填写发行平台链接时本地自动识别平台名（重点覆盖网易云音乐、QQ音乐、酷狗音乐、酷我音乐、汽水音乐、番茄音乐；仅补空、不覆盖手填）；发行日期、发行公司等信息仍由用户手动填写
- 设置「通用」新增「设为默认音频播放器」入口：明确列出 14 种支持播放的音频格式（MP3 / FLAC / WAV / OGG / M4A / AAC / WMA / Opus / APE / DSF / DFF / AIFF / ALAC / MKA，另可关联 .lrc），Windows 可跳转系统默认应用设置由用户确认，macOS / Linux 给出手动步骤，应用不静默修改默认程序；系统层标识固定为 MusicPlayer，与可自定义的品牌名分离，自定义品牌不改安装目录、文件关联与默认应用列表
- 个人中心扩展为本地听歌画像：新增个人签名、问候语实时预览与欢迎页开关、曲库速览（歌曲 / 歌词 / 歌单 / 本地目录）、终身成长档案（累计收听 / 有效播放 / 连续天数 / 日记数）、今日与近 7 天活跃、近 7 天偏好 Top 3 与本地数据 / 隐私摘要；成长计数接入播放计时与日记发布并迁移既有统计，全部数据仅存本机

### Improved
- 歌词库 / 音乐库 / 播放页三表「更多」列统一表头与下拉；专辑默认收进「更多」下拉，不再占列宽；「更多」内新增「查看专辑」项，点击切到音乐库并按该专辑筛选（筛选新增专辑维度）；歌词库表头标题行与搜索合并一行，播放按钮独立首列，歌手 / 时长独立列降低行高
- 备份导入校验扩展：逐字段校验版权记录 / 签约合同 / 发行平台数组，畸形条目整份拒绝并给出字段位置
- 备份纳入侵权取证记录：导出与导入均包含取证记录（本地已有同 id 记录优先保留，关联歌曲已不存在的记录跳过），旧版备份仍可正常导入
- 封面图库移除失效的「按歌曲筛选」框：单歌曲管理模式改由时间轴「管理」或网格卡片「管理封面」进入，按歌曲定位统一走图库搜索框
- 歌曲详情与编辑面板布局优化：详情「版权与签约」卡片整行铺满并内部分三栏、去除重复编辑按钮与重复文件路径并支持打开文件位置；编辑面板加宽至 720px、与详情面板高度统一为 86vh（详情 880px），基础字段两列化、日期标签改为上下结构、修复封面 hover 提示，并统一 portal 层级与窄容器响应式
- 全量标签分析支持把标签中的发行日期与出版方回填到编辑表单的空字段（不覆盖手填值）
- 极简模式顶部菜单收敛：「更多」改为「导航」下拉，对齐侧栏全量 14 项导航（9 项主导航 + 5 项工具，同源同序），筛选 / 排序仅在歌曲列表 / 播放页 / 歌单页显示，下拉层级收敛至全局浮层体系
- 完整 / 极简 / 迷你三态布局入口聚合为底部播放栏单个按钮：左键弹出三态直达菜单、右键按 完整 → 极简 → 迷你 → 完整 循环；移除标题栏极简按钮与侧栏底部迷你按钮，迷你播放器提供同一按钮，主进程统一编排窗口显隐并同步状态

### Fixed
- 通用搜索始终保持全字段子串匹配，不退化为仅按前缀匹配（按歌手、专辑或标题中的任意片段均可命中）
- 播放页歌曲列表补齐「时长」列，表头与数据行统一为 5 列；「更多」按钮改为弹出歌曲操作菜单（此前误触发「下一首播放」）
- 修复播放页 / 专辑页 / 歌单页 / 全局右键打开歌曲详情后「编辑歌曲」点击无反应：缺少局部编辑入口时回退到全局编辑面板，音乐库与封面图库管理页仍走局部入口
- 修复迷你播放器三态布局菜单被播放器卡片遮挡、无法点选切换：浮层层级提升至卡片之上，菜单展开时保持迷你窗展开并按窗口尺寸重算锚点
- 修复启动阶段欢迎页整屏空白 / 一就绪即闪退 / 首次引导保存后插件失效：主窗口改为首绘完成后显示，欢迎页改 fixed 覆盖层并稳定初始化回调，仅迷你冷启动时最大化几何不再提前显出主窗口
- 修复扫描 / 重探时长后自动去重静默删除同名不同格式音频（如 song.mp3 与 song.wav，导致 WAV 未进列表且同名歌词无法关联）：移除后台自动去重，去重统一由音乐库设置中的手动去重（带预检确认）执行
- 修复歌词库「更多」菜单与歌曲右键菜单超出屏幕：浮层改 portal 渲染并做视口夹紧与限高滚动，专辑「更多」锚点对齐按钮，封面图库详情选择器限制高度

---

## [2.5.28] - 2026-12-27

### Improved
- 透明窗按背景条件启用灰度抗锯齿，普通不透明窗保留 Windows ClearType 子像素渲染
- 插件注册日志收口至统一 Logger，插件沙盒 createElement 增加标签白名单
- 迷你窗 / 桌面背景窗队列持久化改为只读，不再用陈旧队列快照覆盖主窗口保存；暂停 / 空闲时切换播放模式也同步迷你窗模式图标
- 封面图库 200ms 合并刷新结果同步广播给全部活跃实例；极简模式筛选 / 排序抽为独立子组件并引入模块级选项缓存
- 歌曲筛选支持空白分词多词查询；构建期可视化 chunk 断言提取为独立可单测模块

### Fixed
- 音频技术参数解析：MP4/ISO BMFF 字段字节序改为大端；新增 Ogg Opus 容器识别（声道数 + 48kHz）
- mpv 属性订阅超时后保持事件守卫至在途同步任务真正结束，晚到的初始属性回放不再覆盖影子状态
- 歌词库「去关联歌词」定位高亮定时器独立持有，目标 ID 消费触发的 effect 重跑不再误清高亮
- 设置页重扫部分文件夹失败时仍清理失效条目，与旧重扫入口行为一致

---

## [2.5.27] - 2026-12-27

### Added
- 3D 星球新增独立「轨道外围散落陨石层」：32 颗有界散落陨石极慢漂移并随低频呼吸缩放/亮度，复用远/近侧分层遮挡

---

## [2.5.26] - 2026-12-27

### Added
- 3D 星球随节奏呼吸动态：轨道陨石缩放与亮度、大气外晕呼应低频节拍，暂停时保持轻微空闲律动（尊重「减少动态效果」）

### Improved
- 可视化 chunk 存在性断言前移至 `vite build` 构建期，不再仅依赖出包后脚本
- 实况图口径在文档与 UI 中明确为「3 秒无声循环短片」，非 iOS Live Photo 配对格式

## [2.5.25] - 2026-12-27

### Improved
- 重新扫描入口收敛至「设置 → 音乐文件夹」，音乐库头部不再重复；扫描进度与结果仍在音乐库页展示
- 侧栏工具项顺序统一为「个性主题 / 设置 / 关于」，同步修正陈旧注释

### Fixed
- 音频引擎属性订阅加 3s 总超时，超时以默认值继续启动，避免 mpv 无响应时卡住首启

## [2.5.24] - 2026-12-27

### Added
- 封面图库点击封面直达歌曲详情（单引用直达、多引用选择），删除封面改为差量更新
- 极简模式覆盖播放页与歌单页，任意页可一键退出极简
- 迷你播放器支持循环模式切换，与主窗口共用播放队列状态

### Improved
- 歌曲详情与播放时惰性解析回填码率 / 采样率，扫描链路不增加 I/O

## [2.5.23] - 2026-12-27

### Added
- 音乐库列头支持三态排序，标题行聚合「文件夹 / 筛选 / 排序」入口
- 极简模式标题栏新增「筛选 / 排序」下拉，与常规模式共用筛选状态
- 音乐库空白处与侧栏右键支持全局歌曲菜单；插队歌曲行显示「下一首」角标

### Fixed
- 迷你播放器播放库外未授权文件时给出可行动提示，不再静默失败

## [2.5.22] - 2026-12-27

### Added
- 歌词库新增「全部 / 已关联 / 仅看缺失」三态筛选与各自计数，打开默认显示已关联
- 封面图库「按歌曲筛选」恢复模糊候选下拉，支持按歌曲 ID 精确选中重名歌曲

### Fixed
- 歌词库 `unknown` 不再误算入缺失，与音乐库歌词口径一致；歌词探测未完成时不再闪空态
- 「去关联歌词」跳转在默认已关联下可达目标歌曲；筛选空态文案与清除入口优化
- 封面图库改写输入不再误退单歌曲管理页；单歌曲模式下搜索与三态筛选联动

## [2.5.21] - 2026-12-27

### Added
- 极简模式标题栏新增「更多」下拉菜单（个性主题 / 设置 / 关于 / 歌曲列表 / 退出极简模式），支持 Esc 与点击外部关闭

### Fixed
- 修复窗口最大化后右上角「还原」按钮图标空白的问题（`Restore` 不存在于 `lucide-react`，改用 `Minimize2` 并收窄按钮图标类型）
- 修复极简模式下「个性主题 / 设置 / 关于」页面不可达的问题（视图路由白名单）

## [2.5.20] - 2026-12-26

> 提交：[`5abaa4c`](https://github.com/Cyanflame123Git123Hub/qingyan-music-player/commit/5abaa4c) · 标签 `v2.5.20`

### Fixed
- 修复点击底部播放器封面仅切到音乐库、未真正滚动到当前播放歌曲行的问题（虚拟列表 DOM 滚动位置未同步）
- 修复智能歌单「有歌词」预设（及有/无歌词规则）回退 `song.lyricPath` 导致命中全部歌曲的问题，统一使用歌词磁盘真实态

### Changed
- 封面图库新增独立搜索框（文件名 / 关联歌曲名与歌手），关联筛选改为「全部 / 未关联 / 已关联」三态，首页默认显示已关联

## [2.5.19] - 2026-12-26

> 提交：[`f5a84e1`](https://github.com/Cyanflame123Git123Hub/qingyan-music-player/commit/f5a84e1) · 标签 `v2.5.19`

### Added
- 点击底部播放器封面可直接切换到音乐库并定位到当前播放歌曲；若该曲被搜索/筛选排除，自动清除筛选条件后滚动居中并短暂高亮

## [2.5.18] - 2026-12-26

> 提交：[`10dfd95`](https://github.com/Cyanflame123Git123Hub/qingyan-music-player/commit/10dfd95b5c42093bb4332ed23864ef966aefcfe4) · [`a8ec58a`](https://github.com/Cyanflame123Git123Hub/qingyan-music-player/commit/a8ec58a)

### Changed
- **启动卡顿 P1**：合并双套启动计时为单一真源并落盘 `[STARTUP]` 行；非首屏视图与沉浸层改为 `React.lazy` 按需分包；启动全库校验与治理清理延后到首帧后空闲；快捷键占用日志收敛汇总；修复统计卡歌词数在空库时漏刷

### Fixed
- **启动卡顿 P0**：路径白名单校验的同步 `realpathSync.native` 改为缓存 + 异步并发，批量 `fs:stat-files` 不再阻塞主进程事件循环
- **启动卡顿 P0**：chokidar 文件监控延后到首帧后空闲启动，并剔除整盘 / 系统卷 / 隐藏目录等不可监控根

## [2.5.17] - 2026-12-26

> 提交：[`af57b0d`](https://github.com/Cyanflame123Git123Hub/qingyan-music-player/commit/af57b0d526a47f1d0cca0176fd8cadbfc908ffa5) · 标签 `v2.5.17`

### Changed
- **音乐库筛选条清洁**：移除「时长(s) 最短 / 最长」输入项；格式筛选由 chip 组收敛为多选下拉（aac / flac / mp3 / ogg / wav），浮层视口定位；智能歌单规则中的时长区间保留不变
- **封面图库关联态显示**：网格卡片区分「已关联（索引真值）/ 同名推断·待确认 / 未关联」三态徽标与说明，共享引用合并进已关联徽标，推断态不再冒充真关联
- **3D 星球可视化**：深浅主题分别调色（浅底抬高暗面、轻压夜侧并补轮廓描边）；自转改为 dt 归一化平滑角速度 + 球面经纬纹理滑动 + 陨石前后遮挡，转速随低频平滑加快

## [2.5.16] - 2026-12-26

> 提交：[`e204d6d`](https://github.com/Cyanflame123Git123Hub/qingyan-music-player/commit/e204d6dfe31e5c2b48785190ec9104ea0809c73f) · 标签 `v2.5.16`

### Fixed
- **歌词数统计口径统一**：播放页「歌词 N 首」改按磁盘歌词文件真实存在性统计，与音乐库「有歌词」筛选、歌词库计数同口径；修复此前因入库按同名推断写入 `lyricPath` 导致歌词数恒等于曲库总数的问题
- **入库假关联清理**：扫描入库不再写入未查磁盘的推断 `lyricPath`，该字段仅承载用户手动关联路径；历史残留数据由真实态缓存兜底
- **歌词库重复探测收敛**：歌词库改消费曲库级 `lyricExistence` 缓存，删除独立 `statusMap` 与重复批量 stat，文件监听变动后三处同步更新
- **播放页搜索计数去重**：搜索词为空时不再重复显示曲库总数，非空时显示「匹配 N 首」
- **删除歌曲缓存同步**：移除单曲 / 清空曲库时同步清理歌词真实态缓存，统计卡不残留已删歌曲计数

### Changed
- 音乐库列表排序切换回顶与筛选回顶合并为同一 effect，修复 React Hooks immutability lint 告警

## [2.5.15] - 2026-12-26

> 提交：[`83d5a29`](https://github.com/Cyanflame123Git123Hub/qingyan-music-player/commit/83d5a2983550f830cd114b2e513cf51de2867801)

### Fixed
- **最大化图标判定**：标题栏最大化态改由主进程广播真实 `isMaximized()`，不再用视口宽高近似，消除全宽手动拉伸误判
- **托盘菜单重建频率**：播放态未翻转时不再重建托盘菜单；渲染层仅在 `isPlaying` 变化时推送
- **电源监听幂等**：`startPowerMonitor()` 重复调用不再重复注册 `resume`；运行中切换输出设备同步更新设备指纹基线
- **空显示器列表保护**：无可用显示器 workArea 时窗口几何回落原点，不再因 `undefined` 崩溃

## [2.5.14] - 2026-12-26

> 提交：[`10226e9`](https://github.com/Cyanflame123Git123Hub/qingyan-music-player/commit/10226e90c53620e161e81ffc4ab093855fb04510)

### Fixed
- **标题降序生效**：音乐库标题表头切换降序时列表真正反转，不再只改表头图标
- **快捷键占用提示**：设置页主动拉取主进程快捷键注册结果，修复首次进入设置页收不到广播的问题
- **引擎初始化提示**：仅当播放栏错误仍是「正在初始化音频引擎…」时清除，不再误删真实播放错误
- **主窗口最终几何**：关闭前写回最终窗口尺寸与位置，不再因状态提前清空而丢失

## [2.5.13] - 2026-12-25

> 提交：[`5847edc`](https://github.com/Cyanflame123Git123Hub/qingyan-music-player/commit/5847edc3602c31bd68f31f7a85ed2ce1cb8b12b4)

### Added
- **歌词格式单源**：新增共享歌词格式表（.lrc / .txt / .docx / .pdf / .md），渲染层候选推断与主进程双击分流共用同一份判定；不注册 .docx/.pdf 为系统文件关联
- **歌词文本编码嗅探**：读取 `.lrc` / `.txt` 自动识别 UTF-8（含 BOM）、UTF-16LE/BE（含 BOM 与无 BOM 启发式）与 GBK，非 UTF-8 歌词不再乱码
- **增强 LRC 逐字歌词解析**：支持行内 `<mm:ss.xx>` 逐字时间戳（兼容行内 `[mm:ss.xx]`），生成字级数据模型（`LyricWord` / `words` / `end` / `timed`）；乱序或缺失时间戳按单调规则丢弃，旧 `.lrc` / `.txt` 行为不变
- **LRC 序列化扩展**：保留 `[ti:]/[ar:]/[al:]/[by:]` 元数据与注释行，输出两位小数时间戳，可选输出逐字标签
- **Tap-to-Sync 打点内核**：`useLyricTap` 行级 / 逐字两级状态机，支持打点、撤销、重打任意行、时间戳偏移校准、层级切换保留已打行时间、超界丢弃

### Fixed
- **时间戳毫秒进位**：序列化时 `59.999s` 等边界值不再输出非法的 `.1000` 毫秒

## [2.5.12] - 2026-12-25

> 提交：[`9e30a7d`](https://github.com/Cyanflame123Git123Hub/qingyan-music-player/commit/9e30a7dde6aaa8b93e7010ace1064f18c20d14d9)

### Added
- **查看歌词小窗**：歌曲右键 / 竖三点菜单「查看歌词」改为就地弹出歌词预览小窗，不跳转歌词页；小窗内保留「在歌词页打开」入口，无歌词时提供空态与关联引导
- **歌词库搜索上移**：歌词库 tab 的搜索框与「仅看缺失」开关上移到歌词页标题行，与音乐库头部同构，搜索词复用全局搜索

### Changed
- **列自定义浮层定位**：音乐库「列」浮层改为视口定位（fixed），空间不足自动向上翻折并按视口夹紧，不再被标题栏遮挡
- **有/无歌词筛选按真实文件判定**：音乐库「有歌词 / 无歌词」筛选不再只看 `lyricPath` 字段，改按候选歌词文件在磁盘上的真实存在性判定，与歌词库口径一致

## [2.5.11] - 2026-12-25

> 提交：[`359afb8`](https://github.com/Cyanflame123Git123Hub/qingyan-music-player/commit/359afb867fe55bb9bff742c8adcdbb502468269c)

### Added
- **智能歌单规则可编辑**：歌单页新增「编辑规则」，复用与音乐库一致的筛选维度（含发行时间、文件夹）+ 排序 + 上限，实时预览命中数并支持常用预设模板；修改经 CAS 持久化
- **智能歌单规则摘要**：歌单头部以 chips 展示当前规则（格式/流派/艺术家/年份/排序/上限等），一眼看清为何命中这些歌
- **歌单添加歌曲弹窗**：手动歌单可从曲库搜索、多选并批量加入，不再只给前 5 首
- **删除歌单二次确认**：确认弹窗写明歌单名称与歌曲数量，避免误删

### Changed
- **手动/智能歌单边界收紧**：右键「添加到歌单」不再列出智能歌单；智能歌单行隐藏拖拽手柄与移除按钮；写入层同步守卫「智能歌单 songIds 恒为空」不变量
- **播放顺序与列表一致**：播放全部与侧栏播放统一传入最近播放序与音乐文件夹根，与列表派生同源同序
- **排序即时生效**：切换排序触发重载；按歌曲数排序按实时派生数量计算，智能歌单不再恒垫底
- **名称与规则校验**：空名、重名（不区分大小写）、年份/时长/发行时间区间倒置、非正整数上限均拒绝并给出原因
- **规则编辑器统一浮层**：收敛到全局 Modal 原语（Esc 关闭、z-index 统一、挂载 body）
- **备份导入规则白名单**：playlists[].rule 逐字段校验并丢弃未知字段，非法规则整份拒绝

---

## [2.5.10] - 2026-12-25

> 提交：[`0d31c0a`](https://github.com/Cyanflame123Git123Hub/qingyan-music-player/commit/0d31c0ae95e374b2e06b74f1133baa04bad17d04) · 标签 `v2.5.10`

### Added
- **更多音频格式**：新增 APE / DSF / DFF / AIFF / MKA / ALAC 六种格式，扫描入库、文件监听、双击打开、歌词与封面同名推断同步支持；双击 `.cue` 时提示「CUE 分轨暂不支持」并跳过（不入库）
- **更新包安全校验**：自动更新只接受 `https` 更新源，非 https 直接拒绝启用，发布者信息缺失时明确告警，不再静默跳过签名校验
- **扫描错误详情**：扫描结果新增失败目录的具体路径与系统错误码（最多 50 条，超出标记截断）以及 `complete` 完整性标记；音乐库与设置页直接显示「哪个目录读不到」，不再只报一个数字
- **新格式标签可读**：APE（APEv2 尾部）、AIFF（ID3 chunk）、DSF（头部 ID3 指针）与尾部 ID3v2 兜底解析；扫描对 APE / AIFF / DSF / DFF / MKA 自动回退读一段文件尾部，新增格式不再全部退化为文件名推断
- **跨平台文件关联**：macOS / Linux 的 `fileAssociations` 与 Windows 同源（14 种音频 + `.lrc`，附 MIME），双击新格式文件在各平台都能唤起应用

### Changed
- **音频扩展名单一真源**：扫描 / 文件监听 / 双击打开 / 歌词推断 / 封面推断 / MIME / Windows 文件关联的硬编码副本收敛到 `src/shared/audio-formats.ts`，新增格式不会再漏改某一条链路
- **更新包签名**：移除 `build.win.verifyUpdateCodeSignature: false`，恢复安装包签名校验默认开启（签名构建由 `scripts/build-electron.cjs` 显式打开）
- **备份导入全有或全无**：导入前先做字段级 schema 校验（歌曲 / 歌单 / 偏好逐字段，问题定位到 `songs[3].duration` 这类路径），畸形备份整份拒绝；写入中途失败按导入前快照回滚曲库、歌单、偏好与内存状态，不再留下半份数据
- **安装包瘦身 61.5MB**：实时频谱支路改由随包 mpv 编码模式（`--of=s16le`）输出 PCM，移除随包 ffmpeg 与 `@ffmpeg-installer` 依赖；频谱帧契约不变（128 频点 / 30fps），打包验收新增「不得再随包 ffmpeg」断言
- **跨平台输出设备**：设备探测按平台选择音频驱动（Windows WASAPI / macOS CoreAudio / Linux PipeWire→ALSA，旧版硬编码 `--ao=wasapi` 在其他平台探测必然为空），输出驱动下拉与平台一致；WASAPI 独占与直通档仅 Windows 可用，其他平台置灰并写明原因，避免「能勾但无效」的开关

### Fixed
- **深色主题下拉框可读性**：主窗口、迷你播放器与桌面背景窗口统一声明 `color-scheme`，原生 `<select>` 弹层随主题渲染，修复深色下选项列表「白底浅字」几乎不可读；`option` 改用不透明底色，并补齐 hover / disabled / 键盘焦点态，19 处下拉的重复内联配色收敛到 `index.css` 全局规则

---

## [2.5.9] - 2026-12-25

> 提交：[`3c83e09`](https://github.com/Cyanflame123Git123Hub/qingyan-music-player/commit/3c83e096f8df2d5debfd41988a0a1a20c673fdb1) · 标签 `v2.5.9`

### Added
- **迷你播放器右键菜单**：卡片右键可直接「打开播放器主界面」或「隐藏迷你播放器」，展开过渡与封面点击一致
- **扫描状态可见**：设置页音乐文件夹区与音乐库顶部显示扫描进度；完成后反馈「已扫过 / 本次新增」首数，不再"点了没反应"
- **按文件夹查看曲库**：音乐库筛选条新增「文件夹」维度，可只看某个音乐文件夹（含子目录）；不在任何文件夹内的导入歌曲归入「其他导入」，设置面板同步列出各文件夹歌曲数并提供「仅查看」
- **音乐库设置面板增强**：重扫显示「第 N/M 个文件夹 · 已处理 x/y 首」并可随时取消；单个文件夹失败不影响其余；去重与清理失效改为先预检再确认；新增添加 / 移除文件夹、打开目录与最后扫描时间
- **失效条目标识与单条移除**：磁盘文件已不存在的歌曲在列表标注「文件缺失」，右键可「移除失效条目」逐条清理（只删曲库记录，不触碰磁盘文件）

### Changed
- **迷你播放器让位**：主界面打开或被激活时自动收起；主界面最小化 / 隐藏时只在后台正在播放才自动回来，暂停中不打扰；设置页新增「主界面打开时自动收起迷你播放器」开关
- **大目录扫描分批**：每批最多解析 / 入库 120 首，批间让出一帧，新歌边扫边出现；扫描期间不再把整张列表切成「加载中」占位
- **扫描后处理分批**：补时长按 150 首一批增量写回，全库 stat 校验按 500 路径一批请求，万首级目录下界面保持可交互
- **深层 / 多目录扫描状态**：遍历阶段显示「已访问 N 个目录 · 发现 M 首 · 当前目录」，多目录扫描显示「第 N/M 个文件夹」，设置页在对应目录旁标注「扫描中」
- **桌面背景与主界面解耦**：主界面在前台时挂起壁纸层绘制、取消全屏鼠标移动转发，壁纸层柱数 96 → 64
- **空库 / 加载失败 / 筛选无结果不再整页替换**：标题、搜索、筛选条与重新扫描入口常驻；空库扫描时进度与「取消扫描」可见可点，内容也不再被底部播放条遮挡
- **状态提醒统一**：扫描进度、文件夹失败、扫描结果、标签降级与设置面板提示收敛为同一套横幅，极简视图保留进度与取消；亮色主题下横幅边框恢复可见
- **空态统一**：音乐库、播放页、歌词库与歌单共用同一空态组件，文案与按钮口径一致，并随「字体大小」设置缩放
- **右键菜单头部**：显示「标题 · 艺术家」，无标签音频也能判断是哪首歌
- **性能**：多目录重扫与导入改为串行执行，失效校验复用一次 stat 结果，时长探测修复并发槽位冲突，分类索引改为增量写入，筛选选项延迟计算，播放页不再重复整库加载

### Fixed
- **品牌快捷方式写入**：系统 `writeShortcutLink` 恒返回 false 时改用 PowerShell `WScript.Shell` 兜底，桌面 / 开始菜单 / 公共入口不再「已保存但快捷方式未更新」
- **托盘单击行为**：单击托盘图标默认回到播放器主界面（原为迷你播放器），仍可在设置中切回
- **开启桌面背景后主界面卡顿 / 未响应**：去掉全屏窗口的 `forward` 鼠标转发，并让壁纸层在主界面为前台时暂停绘制
- **音乐库卡住 / 未响应**：修复大库全量替换时的 O(N²) 排序、多目录重扫与导入并发交错、主进程同步目录读取阻塞消息泵、文件监听批量事件被丢弃
- **快捷方式失败原因显示乱码**：PowerShell 输出按系统代码页（GBK）解码，失败提示恢复为可读中文
- **封面跨格式更换等用例超时**：清理 E2E 遗留临时音频并更新行内入口定位器（测试侧）

---

## [2.5.8] - 2026-12-24

> 提交：[`15a2de4`](https://github.com/Cyanflame123Git123Hub/qingyan-music-player/commit/15a2de4) · 标签 `v2.5.8`

### Added
- **歌曲操作菜单**：音乐库、播放页与歌单行统一提供竖三点与鼠标右键菜单，含下一首播放 / 添加到歌单 / 查看歌曲信息 / 查看歌词 / 打开文件所在位置；歌词页支持只读聚焦非播放曲目
- **音乐库自定义显示列**：默认只显示艺术家与专辑，发行年份、流派、码率、采样率、文件大小、加入曲库、发行日期、发行公司、版权来源等 11 个可选列按需勾选并持久化，虚拟滚动占位行同步列数
- **极简模式**：主界面只保留搜索、歌曲列表与底部播放栏，隐藏侧边栏 / 筛选条 / 背景动效；标题栏与个性主题页均可切换并持久化，极简下忽略详细筛选条件
- **迷你播放器三首临时列表**：展开态显示上一首 / 正在播放 / 下一首，点击邻曲切歌；新增 `utils/audioMirror` 统一主窗口广播口径
- **桌面背景歌词**：桌面层窗口展示当前行与下一行歌词（复用歌词缓存与解析），与实时频谱一起铺在壁纸层
- **歌词金句卡片新增实况图与短视频**：实况图 3 秒无声循环短片（支持全部常用比例）、短视频 10 秒带金句时间点起的原始音频；动图 GIF 限定 1:1 大字卡片，其他比例自动回落静态卡；卡片记录区分四种类型
- **音频设备反馈**：无可用音频输出设备时给出全局提示；输出参数切换显示「切换中」并在重启后自动恢复播放
- **品牌自定义重建快捷方式**：设置页新增「重建快捷方式」，写入失败不再静默，逐目标返回桌面 / 开始菜单结果
- **文件关联迷你启动**：双击音频文件默认仅弹出迷你播放器、不弹出主窗口（冷启动 `show: false`，热启动主动 `hide()`），由 `ensureMiniWindowVisible()` 统一入口并广播权威可见状态；设置页「通用」可关闭该行为
- **主进程启动偏好**：新增 `src/main/launch-prefs.ts`，独立持久化 `userData/launch-prefs.json`（`fileAssocMiniOnly` / `miniAlwaysOnTop` / `trayClickMini`，默认全开），冷启动首帧可读；`launch-prefs:get/set` 写入限主窗口主 frame，串行写盘 + 失败告警
- **托盘与全局快捷键快捷唤起**：托盘图标单击默认切换迷你播放器（可回退旧行为：切换主窗口显隐）；新增 `Alt+M` / `Cmd+Option+M` 全局快捷键，主进程直接切换、不依赖渲染层
- **`.lrc` 双击分流**：新增 `app:open-lyric` / `onOpenLyricFiles` 通道；优先用 `audioCandidatesForLyric` + `statFiles` 探测同名音频，命中则导入播放并绑定 `lyricPath`；未命中则进入歌词页只读预览，支持「关联到当前歌曲」「关闭预览」。含 `.lrc` 时强制显示主窗口
- **操作成功 Toast**：`uiStore.infoMessage` 与播放栏 accent 色成功提示，与 `audioError` 互斥、3s 自动消失
- **下一首播放**：音乐库、播放页与歌单行统一提供「下一首播放」；`enqueueNext` 只写独立 FIFO `interrupt` 队列，不在点击当刻切歌，仅自然播完或手动下一首时消费；支持同曲去重、100 首上限、四种播放模式、历史回退与持久化，无当前曲时才降级为立即播放
- **测试覆盖**：新增 `tests/unit/songContextMenu.test.ts`、`libraryColumns.test.ts`、`audioMirror.test.ts`、`lyricCardVideo.test.ts`、`inferLyricPath.test.ts`、`launchPrefs.test.ts`、`nextPlay.test.ts`、`externalFileOpen.test.ts` 与 E2E `tests/e2e/electron/file-association.spec.ts`；`brandingShortcuts.test.ts` 补快捷方式写入校验用例，`openFiles.test.ts` 补音频/歌词分流用例，`ipcMainHandlers.test.ts` 补启动偏好 IPC 权限与置顶热更新用例
- **主进程崩溃取证日志**：`index.ts` 模块加载期注册 `render-process-gone`（带 PID / URL / reason / exitCode / crashDumps）/ `child-process-gone`（GPU 等子进程）/ `preload-error` / `did-fail-load`，走 `err` 落盘 `userData/logs`；`windows.ts` 创建迷你窗口前输出 `createMiniWindow` 阶段日志，用于定位 E2E 偶发进程被关闭（`Target page closed` + crashpad not connected）的原生崩溃源

### Improved
- **桌面背景改为桌面层语义**：窗口 `focusable: false` + `setIgnoreMouseEvents(true, { forward: true })` + `setAlwaysOnTop(false)` + `showInactive()`，鼠标完全穿透、不抢焦点、不遮挡其他软件，与「全屏沉浸模式」职责彻底拆分
- **迷你播放器跟随系统主题**：`theme = system` 时监听系统深浅色变化实时切换；重新显示时主动请求主窗口快照，不再停留在上次播放状态
- **迷你窗口展开高度**：卡片 90px → 162px，容纳三首临时列表；邻曲条目补齐术语与截断处理
- **音频输出切换恢复播放**：`MpvController.setAudioOutput` 重启输出后重载原曲目并 seek 回原进度，避免「界面在播但无声」
- **库外音频目录授权**：导入音乐库目录外的音频时按目录授权，重启后从队列恢复不会加载失败
- **音乐库列浮层与右键菜单统一外观**：`--glass-panel` + `md` 模糊 + `deep` 阴影，支持 `Esc` 关闭；自选文本列恢复次要色，当前播放行艺术家仍高亮
- **命令行文件分流**：`open-files.ts` 新增 `LYRIC_FILE_RE`、`classifyCommandLineFiles`、`lyricFilesFromCommandLine`，一次扫描拆分音频与歌词；`index.ts` 以 `handleExternalFiles` 统一冷/热启动、`second-instance` 与 macOS `open-file`，双投递队列均 `markReady()`
- **窗口控制统一入口**：`windows.ts` 支持 `createMainWindow({ show?: boolean })`（隐藏启动时 dev 不弹 DevTools）、`alwaysOnTop` 读启动偏好；新增 `ensureMiniWindowVisible()` / `toggleMiniWindow()` / `applyMiniAlwaysOnTop()`，托盘菜单、`mini-window:toggle` 与全局快捷键全部收口
- **扩展名单一真源**：`inferLyricPath.ts` 抽 `AUDIO_EXTS` 供音频→歌词与歌词→音频推断共用
- **设置页**：「通用」新增 3 个启动偏好开关，经 `getLaunchPrefs` / `setLaunchPrefs` 与主进程同步
- **外部文件启动跳过欢迎页**：新增 `app:launch-context` / `getLaunchContext`，文件关联或命令行唤起时 `main.tsx` 直接进入应用，不再停留欢迎页阻塞事件投递（手动启动仍显示欢迎页）
- **出包验收口径修正**：`verify-dist.cjs` / `verify-asar.cjs` 改为按内容签名（`renderFx` + `createFxState` + `hasAudioSignal`）识别可视化 chunk，不再依赖 `SpectrumVisualizer-*.js` 文件名，避免共享 chunk 改名导致正常产物被误判

### Fixed
- **下一首播放无反馈**：播放栏 footer 的 `overflow: hidden` 会裁剪反馈 Toast，三个提示层上移到卡片上方 fixed 层
- **品牌图标切换闪烁**：推荐图标仅忙碌项禁用，移除整组 opacity 过渡
- **开始菜单快捷方式未重建**：`writeShortcutLink` 返回 false / 写后不存在即判失败，子目录失败回落根目录，并新增 `branding:rebuild-shortcuts` 与设置 UI
- **ready 前创建窗口风险**：macOS `open-file` 早于 `app.ready` 触发时仅暂存路径（`preReadyFiles`），`whenReady` 合并 `process.argv` 后统一判定冷启动窗口可见性与投递，避免提前创建 BrowserWindow
- **热启动主窗口并排弹出**：`fileAssocMiniOnly` 分支主动 `hide()` 已可见主窗口（仅 hide、不 destroy，避免触发 `window-all-closed` 退出应用）
- **歌词关联成功提示语义**：不再误用 `audioError` 播放失败 Toast，改走 `infoMessage` 成功通道
- **歌词预览态监听闭包**：歌词加载 effect 依赖补 `isPreview`，避免退出预览后 `onLyricUpdated` 仍按旧闭包屏蔽外部刷新
- **启动偏好写盘竞态**：串行化写盘保证磁盘内容与最后一次内存态一致，读/写失败不静默吞掉
- **冷启动文件关联投递丢失**：原以 `did-finish-load` 作为投递就绪信号，此时 React 监听尚未挂载，音频 / `.lrc` 事件会被丢弃；改为渲染层全部监听注册完成后经 `app:renderer-ready` 主动报到，`markReady()` 后再投递
- **冷启动文件关联被欢迎页阻塞**：默认 `showWelcome: true` 时欢迎页期间 `App` 未挂载，文件关联事件无人接收且窗口停在欢迎页；外部文件唤起时跳过欢迎页
- **混合音频/歌词打开竞态**：外部音频与 `.lrc` 事件共享串行任务链，避免同路径并发导入和播放状态互相覆盖；同名音频已起播时仅更新歌词绑定，不重复起播或重建队列
- **插队曲重启一致性**：`currentSong` 恢复后与原队列当前项不一致时，校准原队列索引或重建内存中的 `activeInterrupt`，避免重复入队及错误的离开曲历史
- **歌词手动关联失败反馈**：捕获歌曲更新异常并通过错误 Toast 告知用户，预览保留且不再产生未处理 Promise 拒绝
- **满额队列重复提示**：100 首上限下再次点击当前曲或已入队歌曲时优先提示已存在，不再误报容量溢出
- **关于页版本比较文案**：当前版本高于最新 Release 时分别显示两个版本号，不再错误显示「已是最新版本」并重复同一个版本号
- **E2E 环境播放态 flaky**：无音频设备宿主下 mpv `file-loaded` 后约 25ms 即 `end-file error`（播放态窗口过短），`--ao=null` 下则 3 秒曲目播完自动续播覆盖模拟清空广播；E2E 基座注入 `QYMP_E2E_AO_NULL` 强制空输出、注入音乐后等待 `qy:fs-applied` 静默避免表格 detach、清空用例先暂停 mpv 冻结续播

> 涉及文件（64）：`src/main/index.ts`、`src/main/ipc.ts`、`src/main/open-files.ts`、`src/main/tray.ts`、`src/main/windows.ts`、`src/main/branding.ts`、`src/main/mpv/MpvController.ts`、`src/main/launch-prefs.ts`（新增）、`src/preload/index.ts`、`src/renderer/main.tsx`、`src/renderer/App.tsx`、`src/renderer/MiniPlayerApp.tsx`、`src/renderer/mini.tsx`、`src/renderer/types/api.ts`、`src/renderer/types/base.ts`、`src/renderer/types/models.ts`、`src/renderer/utils/inferLyricPath.ts`、`src/renderer/utils/requestNextPlay.ts`（新增）、`src/renderer/utils/audioMirror.ts`（新增）、`src/renderer/utils/libraryColumns.ts`（新增）、`src/renderer/utils/lyricCardVideo.ts`（新增）、`src/renderer/hooks/useAppEventListeners.ts`、`src/renderer/hooks/useMiniAudioSync.ts`、`src/renderer/stores/uiStore.ts`、`src/renderer/stores/queueStore.ts`、`src/renderer/stores/audioStore.ts`、`src/renderer/stores/libraryStore.ts`、`src/renderer/stores/settingsStore.ts`、`src/renderer/components/SongContextMenu.tsx`（新增）、`src/renderer/components/DesktopBackgroundApp.tsx`、`src/renderer/components/layout/Shell.tsx`、`src/renderer/components/layout/Titlebar.tsx`、`src/renderer/components/layout/UnifiedPlayerBar.tsx`、`src/renderer/components/views/LyricsView.tsx`、`src/renderer/components/views/LibraryView.tsx`、`src/renderer/components/views/PlayerView.tsx`、`src/renderer/components/views/PlaylistView.tsx`、`src/renderer/components/views/SettingsView.tsx`、`src/renderer/components/views/AboutView.tsx`、`src/renderer/components/views/AudioQualitySection.tsx`、`src/renderer/components/views/ThemeView.tsx`、`src/renderer/components/views/LyricCardModal.tsx`、`src/renderer/components/views/LyricCardGallery.tsx`、`src/renderer/components/views/playlist/SongRow.tsx`、`src/renderer/index.css`、`src/shared/changelog.ts`、`src/shared/miniGeometry.ts`、`vite.config.ts`、`scripts/verify-dist.cjs`、`scripts/verify-asar.cjs`、`tests/unit/songContextMenu.test.ts`（新增）、`tests/unit/libraryColumns.test.ts`（新增）、`tests/unit/audioMirror.test.ts`（新增）、`tests/unit/lyricCardVideo.test.ts`（新增）、`tests/unit/inferLyricPath.test.ts`（新增）、`tests/unit/launchPrefs.test.ts`（新增）、`tests/unit/nextPlay.test.ts`（新增）、`tests/unit/externalFileOpen.test.ts`（新增）、`tests/unit/openFiles.test.ts`、`tests/unit/ipcMainHandlers.test.ts`、`tests/unit/queueStore.test.ts`、`tests/unit/audioStore.test.ts`、`tests/unit/libraryStore.test.ts`、`tests/unit/brandingShortcuts.test.ts`、`tests/unit/mpvController.test.ts`、`tests/unit/aboutUpdateCheck.test.ts`、`tests/unit/viewRenderGuard.test.ts`、`tests/e2e/electron/fixtures/electronApp.ts`、`tests/e2e/electron/fixtures/testMusic.ts`、`tests/e2e/electron/file-association.spec.ts`（新增）、`tests/e2e/electron/mini-window.spec.ts`、`docs/user/guide/library.md`、`docs/user/guide/playback.md`、`docs/user/guide/personalization.md`。
> 验证：`type-check` / `lint` / `990` 单测（83 文件）/ `vite build` / `verify-dist` 全通过；文件关联 E2E 3/3 通过；`mini-window.spec.ts` 连续 3 轮 21/21 通过。

---

## [2.5.7] - 2026-12-24

> 提交：[`d3ed241`](https://github.com/Cyanflame123Git123Hub/qingyan-music-player/commit/d3ed2417bd4461ac107f6784cb24fae883f0d12a) · 标签 `v2.5.7`

### Added
- **文档站首页改版**：品牌 Hero 与主按钮「下载最新版」、带图标与链接的特性卡、支持平台与版本号徽章（版本由构建期自动注入）；新增 Windows / macOS / Linux 三张平台界面预览卡，各配对应平台下载按钮
- **文档站 SEO 与基础体验**：新增站点 logo、favicon 与 Open Graph 分享图，每页 canonical / og:url，构建后自动生成 `sitemap.xml`；搜索、404 与主题开关等界面文案中文化
- **三平台发布流水线**：`release.yml` 改为 Windows x64 / macOS arm64 / Linux x64 矩阵构建，自动拉取各平台 mpv 运行时，Release 同时上传 `.exe`、`.dmg`、`.AppImage`

### Improved
- **工作流升级 Node.js 24**：CI / 文档 / 发布工作流统一 Node.js 24；`electron-builder` 改经 `pnpm exec` 调用，修复 Node 24 下 `npx` 无法解析本地 CLI 的问题
- **公开文档门禁**：放行文档站自定义主题与静态资源目录，构建产物继续排除

---

## [2.5.6] - 2026-12-24

> 提交：[`24005ca`](https://github.com/Cyanflame123Git123Hub/qingyan-music-player/commit/24005caec452301b7b1f789c452fb3bffba4b8e1) · 标签 `v2.5.6`

### Added
- **关于页新增「检查更新」**：点击后由主进程查询 GitHub Releases 最新正式版（8 秒超时，仅接受本仓库发布页链接），只读检测、不下载不安装不后台轮询；发现新版本时显示版本号与「前往下载」入口，失败时给出明确提示

### Improved
- **关于 / 个性主题 / 设置三页宽度统一**：统一为 960px 版心并移除嵌套滚动条，滚动交由外层容器处理，三页观感一致
- **安装包依赖精简**：`@ffmpeg-installer/ffmpeg`、`chokidar`、`dexie`、`lucide-react`、`zustand` 均仅构建期使用或已由 Vite 打进产物，移入 `devDependencies`，`dependencies` 归零；`app.asar` 27.34 MB → 3.76 MB，`app.asar.unpacked` 61.52 MB → 0.05 MB，Windows 安装包 183.19 MB → 165.08 MB（-17.27 MB / -9.9%）
- **打包验收防回归**：`verify-asar` 新增断言，确保 `node_modules` 不再混入 `app.asar` 与 `app.asar.unpacked`
- **文档同步**：FAQ 与隐私声明补充手动检查更新的联网行为说明

---

## [2.5.5] - 2026-12-24

> 提交：[`20cfe3d`](https://github.com/Cyanflame123Git123Hub/qingyan-music-player/commit/20cfe3d688bb1aa78e2bdfe2a9025e060965dd04) · 标签 `v2.5.5`

### Added
- **封面图库管理内关联歌曲**：封面网格卡片与时间轴「管理」页均支持搜索并多选歌曲，把已有封面共享关联到多首歌曲（不复制文件，反馈关联 / 重复 / 缺失统计）
- **封面图库管理分层**：时间轴分组经「管理」进入单歌曲管理页，管理页内「退出管理页」返回封面图库总览；管理页默认预览首张封面，便于直接操作

### Improved
- **个性主题页布局整理**：页头置顶「导入主题 / 导出主题」，主题外观、字体与显示、背景与动效、应用品牌分区呈现
- **设置页布局重构**：页面居中并补充标题说明与图标；重新分组为基本设置（2×2 平衡排布）、音频输出、数据管理；数据治理改为双栏（规则说明紧跟规则名、指标自适应网格）；数据维护拆分为数据备份 / 曲库快照 / 清除旧缓存子卡；音质与输出参数改双列并加宽播放引擎下拉框；统一按钮与复选框样式并补充文件夹空态提示
- **忽略本地 AI 助手工作目录**：`.gitignore` 新增 `.workbuddy/` 规则

### Fixed
- 修复个性主题页点击系统推荐图标切换时按钮位置与品牌卡片高度抖动
- 修复封面图库关联歌曲后原封面卡片未刷新且产生封面副本的问题
- 补齐时间轴「管理」页的关联歌曲能力，并将「退出管理页」归位到单歌曲管理层级（图库总览不再展示）

---

## [2.5.4] - 2026-12-23

> 提交：[`fb83309`](https://github.com/Cyanflame123Git123Hub/qingyan-music-player/commit/fb8330962f791785772b20a7cf3a8002aae1b67c)

### Added
- **系统推荐图标新增双音符青焰系列**：新增 3 枚图片预设（双音符·橙焰 / 双音符·青焰 / 双音符·流光），母稿与 256×256 PNG 纳入 `pnpm icons` 统一生成，点击后经统一 PNG → ICO / 托盘转码链路应用，保留原有 emoji 预设

### Improved
- **默认品牌图标焕新**：按新主视觉（深空青黑圆角底 + 发光青色单音符 + 暖橙余烬）重绘，重新生成多尺寸应用图标 / ICO、托盘默认与播放态、favicon / PWA / Apple Touch 图标及安装 / 卸载向导侧栏

---

## [2.5.3] - 2026-12-23

> 提交：[`be617f4`](https://github.com/Cyanflame123Git123Hub/qingyan-music-player/commit/be617f40004ef1e4416e150c4707183c84163f7d)

### Improved
- **关于页版本记录支持折叠**：最新版本常驻展开并标注「最新」，历史版本默认折叠；支持单条展开/收起与一键「展开全部 / 收起全部」，折叠标题右侧显示该版本新增 / 优化 / 修复的条目数量摘要（`aria-expanded` / `aria-controls` 同步无障碍状态）

---

## [2.5.2] - 2026-12-23

> 提交：[`d83870e`](https://github.com/Cyanflame123Git123Hub/qingyan-music-player/commit/d83870e18ec93838dac8c8188a4a4909493ad325) · 标签 `v2.5.2`

### Added
- **关于页项目仓库入口**：版本信息卡片展示仓库地址，点击经 `shell.openExternal`（仅放行 http/https）用系统浏览器打开

### Improved
- 技术栈文档同步到实际依赖：README 徽章与表格更新为 Electron 44 / React 18 / TypeScript 5.5 / Vite 6 / electron-builder 26 / Zustand 4 / Dexie 4 / Vitest 4 + Playwright，音频链路更正为 mpv（随包内置）+ ffmpeg
- 关于页描述补充真实音频链路（内置 mpv / ffmpeg 运行时），致谢列表补入 mpv、ffmpeg

### Fixed
- 修复日记「正在听」状态与收听时长重复计数：自动累积以播放态为唯一触发源，镜像窗口只读取持久化数据、不再写回

---

## [2.5.1] - 2026-12-23

> 提交：[`63baed3`](https://github.com/Cyanflame123Git123Hub/qingyan-music-player/commit/63baed3d43db62d3a8993e1f638edc1e0bd9215f) · 标签 `v2.5.1`

### Added
- **个人中心**：锁定艺术家主页、专属歌曲目录（目录内歌曲自动把艺术家名修正为锁定名称）、独家信息与数据汇总（仅汇总锁定艺术家），含主页展示设置
- **封面双向关联**：歌曲编辑可从图库选择已有封面直接关联（共享引用不复制）；封面图库支持一次把同一封面关联到多首歌曲，并在卡片上展示全部引用歌曲

### Improved
- 播放链路审核：真实播放 E2E 适配 mpv 起播时序（先等进度/时长就绪再断言，seek 落点以主进程影子状态为准），播放/暂停/上一首/下一首/进度/音量/静音/循环/跨窗口控制 28 条用例全绿
- mpv 播放状态以主进程 `mediaLoaded` 为真源：`MpvAudioService` 就绪态跟随 `connected && mediaLoaded`，过期加载结果与迟到的初始状态快照不再回写

### Fixed
- 修复重启后音量 / 静音 / EQ / 跨淡出未下发到播放引擎，表现为音量条与实际响度不一致、已启用的 EQ 预设失效
- 修复迷你播放器与桌面背景窗口的文档标题被构建期品牌改写为应用名
- 修复均衡器弹出面板的关闭按钮与「启用」开关重叠遮挡
- 修复播放层加载等待、暂停意图、音量同步与错误上报的稳定性问题
- 修复更改输出配置、mpv 停止或崩溃后点播放时界面显示「播放中」但实际无声：`MpvController.play()` 在无已加载媒体时自动重载上次曲目，`seek` 增加就绪守卫，崩溃自愈后恢复原播放进度
- 修复首次启动 / 重启后 mpv 回放默认属性把音量重置为 100%、静音失效：属性同步期屏蔽回放事件，并按期望音量 / 静音值重放
- 修复迷你播放器或桌面背景窗口写回共享持久化，导致 `currentSong.path` 被清空、重启后点播放无反应；镜像窗口存储改为只读，播放时按队列快照补回路径
- 修复迷你播放器在主窗口清空歌曲或切歌后残留旧曲目、出现「幽灵播放态」：同步清空当前歌曲与播放状态，作废被引擎拒绝的进度 / 音量操作

---

## [2.5.0] - 2026-12-23

> 提交：[`131ea15`](https://github.com/Cyanflame123Git123Hub/qingyan-music-player/commit/131ea15a46f37fece262a929892b3bd34725655d) · 标签 `v2.5.0`

### Added
- 版本基线 2.5.0：按更新后的改进计划推进 libmpv 播放引擎升级（P0）与发布可信门禁
- **mpv 播放层**：独立 mpv 进程（JSON IPC）承接解码与输出，EQ 关闭真旁路，WASAPI 独占失败自动回退共享；`IAudioService` 双引擎契约并保留旧 Web Audio 回退开关
- **实时频谱**：独立 ffmpeg PCM 解码支路 + 主进程 128 频点帧，可视化与桌面背景消费真实频谱，关闭时零开销
- **随包运行时与合规**：mpv / ffmpeg 二进制与 GPL/LGPL 许可随安装包分发（`extraResources` + 构建期验收），三平台路径解析与暂存脚本

---

## [2.4.0] - 2026-12-23

> 提交：[`30faac0`](https://github.com/Cyanflame123Git123Hub/qingyan-music-player/commit/30faac0f85a6fc2e3e60f52973645220e69644a7) · 标签 `v2.4.0`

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

> 提交：[`cf0e9e4`](https://github.com/Cyanflame123Git123Hub/qingyan-music-player/commit/cf0e9e4b17993bd12b5762fcc35cc663c2c8eeca) · 标签 `v2.3.0`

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

> 提交：[`0f79f4b`](https://github.com/Cyanflame123Git123Hub/qingyan-music-player/commit/0f79f4bdab725fdd4e389529888bbd339f2b4cd0) · 标签 `v2.2.0-alpha`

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

> 提交：[`c594fa8`](https://github.com/Cyanflame123Git123Hub/qingyan-music-player/commit/c594fa8aa2de57eea5f9ca7f01ed21a63b6b1e45)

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

> 提交：[`1e32fe0`](https://github.com/Cyanflame123Git123Hub/qingyan-music-player/commit/1e32fe09bcf38023e5d00a3853bf79a1e7a60bbe)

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

> 提交：[`<shorthash>`](https://github.com/Cyanflame123Git123Hub/qingyan-music-player/commit/<fullhash>) · 标签 `vX.Y.Z`（无标签时省略）

### Added / Changed / Fixed / Removed / Deprecated
- ...
-->
