# 青焰音乐日记 v2.5.33

基于插件架构的桌面音乐播放器

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](../LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.5-blue.svg)](https://www.typescriptlang.org/)
[![React](https://img.shields.io/badge/React-18-green.svg)](https://react.dev/)
[![Electron](https://img.shields.io/badge/Electron-44-black.svg)](https://www.electronjs.org/)
[![Vite](https://img.shields.io/badge/Vite-6-purple.svg)](https://vite.dev/)

## 技术栈

| 层次 | 技术 |
|------|------|
| 框架 | Electron 44 + React 18 + TypeScript 5.5 |
| 构建 | Vite 6 + electron-builder 26 |
| 状态管理 | Zustand 4（persist 持久化） |
| 数据库 | Dexie.js 4 (IndexedDB) |
| 测试 | Vitest 4（单元）+ Playwright（Electron E2E） |
| 音频引擎 | mpv（随包内置子进程，频谱支路复用其编码模式输出 PCM） |
| 频谱分析 | Web Audio API（AnalyserNode） |
| 图标 | lucide-react |
| 插件系统 | 自研沙盒架构 |

## 目录结构

```
electron-v2/
├── src/                          # 源代码
│   ├── main/                     # Electron 主进程
│   │   └── index.ts              # 入口：窗口管理、IPC、托盘
│   ├── preload/                  # 预加载脚本
│   │   └── index.ts              # contextBridge 安全桥接
│   ├── shared/                   # 主 / 渲染共享（扫描策略、版本记录、契约）
│   └── renderer/                 # 渲染进程
│       ├── main.tsx              # 主窗口入口
│       ├── mini.tsx              # 迷你窗口入口
│       ├── App.tsx               # 根组件
│       ├── types/                # TypeScript 类型定义
│       ├── stores/               # Zustand stores
│       ├── services/             # 业务服务层
│       ├── components/           # React 组件
│       │   ├── layout/           # 布局组件（Shell/Titlebar/Sidebar/PlayerBar）
│       │   ├── views/            # 视图组件（Player/Playlist/Library/Settings/Lyrics）
│       │   └── mini/             # 迷你窗口组件
│       ├── plugins/              # 插件系统
│       │   ├── interfaces.ts     # 接口契约
│       │   ├── sandbox.ts        # 执行沙盒
│       │   ├── PluginBase.ts     # 插件基类
│       │   ├── PluginManager.ts  # 管理器
│       │   ├── manifest.ts       # 清单验证
│       │   ├── StatsPlugin.ts    # 播放统计插件
│       │   ├── ResumePlugin.ts   # 断点续播插件
│       │   └── registry.ts       # 随包插件自动发现与安装
│       ├── parsers/              # 解析器
│       └── utils/                # 工具函数
├── config/                       # 多环境配置
│   ├── index.ts                  # 配置加载器
│   ├── dev.ts                    # 开发环境
│   ├── prod.ts                   # 生产环境
│   └── test.ts                   # 测试环境
├── tests/                        # 测试
│   ├── setup.ts                  # 测试全局设置
│   ├── unit/                     # 单元测试（Vitest）
│   ├── integration/              # 集成测试
│   └── e2e/electron/             # Playwright + Electron 端到端
├── scripts/                      # 构建 / 发版 / 校验脚本
├── docs/                         # VitePress 用户文档站
├── assets/                       # 静态资源（图标等）
├── package.json
├── tsconfig.json
├── vite.config.ts
├── vitest.config.ts
├── playwright.config.ts
└── .eslintrc.cjs
```

## 快速开始

```bash
# 安装依赖
pnpm install

# 开发模式
pnpm dev

# 构建
pnpm build
# Windows 安装包（release/）
pnpm build:win

# 代码签名：通过 CSC_LINK / CSC_KEY_PASSWORD 环境变量提供证书与口令（见 scripts/build-electron.cjs）
# 未配置 CSC_LINK 时产物为未签名版本，SmartScreen 会提示“发布者未知”

# 测试
pnpm test          # 运行所有测试
pnpm test:watch    # 监听模式
pnpm test:coverage # 覆盖率报告

# E2E 测试
pnpm test:e2e
```

## 发布流程

- 推送 `vX.Y.Z` 标签自动触发 `.github/workflows/release.yml`：版本一致性 gate → Windows / Linux / macOS 三平台独立 job 并行构建（各平台独立 Runner 与超时，可单独重跑失败平台） → 创建草稿 Release → 资产传齐并复核后自动发布，无需手动触发或配置仓库变量；已发布版本拒绝重跑（不可变 Release）。
- 标签版本必须与 `package.json` 的 `version` 一致；发布前运行 `pnpm verify:version` 与 `pnpm verify:public-docs`。
- 标签须显式推送（`git push origin vX.Y.Z`）：`git push --follow-tags` 只推 annotated tag，不推 lightweight tag。
- 自动更新默认关闭：需在运行时配置 `MUSIC_PLAYER_ENABLE_AUTO_UPDATE=1` 与 https 的 `MUSIC_PLAYER_UPDATE_FEED_URL`；发布 workflow 当前不注入这两个变量。
- `.github/workflows/cleanup-failed-runs.yml` 每周一 04:00 UTC 自动清理所有工作流的失败运行记录（仅删除运行记录、日志与临时构建产物副本，不影响代码、标签与已发布 Release）；也可手动触发，或本地带 `GITHUB_TOKEN` 运行 `scripts/cleanup-failed-runs.cjs`（默认仅 `Release`，加 `--all` 清理全部）。

## 插件开发

完整契约与示例见 [docs/developer/plugins.md](./docs/developer/plugins.md)。最小流程：

```typescript
// 1. 继承 BasePlugin（不直接 import stores / services，只通过插件上下文交互）
import { BasePlugin } from '@/plugins/PluginBase'

class MyPlugin extends BasePlugin {
  constructor() {
    super({
      id: 'my-plugin',
      name: '我的插件',
      version: '1.0.0',
      description: '功能描述',
      author: '作者',
      permissions: ['read:audio'], // 未声明 read:audio 时音频桥为拒绝型
      configSchema: {
        enabled: { type: 'boolean', default: true, label: '启用' },
      },
    })
  }

  async onLoad()    { /* 读取配置 / 恢复状态 */ }
  async onEnable()  { /* 通过 this._app.audio / this.on(...) 绑定事件 */ }
  async onDisable() { /* 退订、清理 */ }
}

// 2. 把文件放在 src/renderer/plugins/MyPlugin.ts 并导出 BasePlugin 子类即可：
//    registry.ts 通过 import.meta.glob('./*Plugin.ts') 自动发现并注册，
//    无需修改注册表；宿主已先 setContextFactory，注册时自动按权限注入上下文。
```

插件机制要点：生命周期状态同步回插件实例并带 3 秒超时隔离；依赖与版本兼容性门禁（缺失依赖 / 版本不符 / 循环依赖拒绝加载）；事件总线来源按 `manifest.emits` 校验且按插件身份绑定；宿主事件经 `hostEvents` 注入；`configSchema` 提供默认值与设置页参数表单；设置页展示插件描述、权限、健康汇总，支持非核心插件移除与内置插件重新安装，并支持插件配置 / 沙盒数据的 JSON 导出与安全合并导入（不加载外部代码）。运行期外部 JS 插件包因 CSP 与信任模型暂不支持，详见开发者指南。

## 文档

- 用户文档（使用指南 / 常见问题 / 隐私声明 / 版本记录）：[打开文档站](https://cyanflame123git123hub.github.io/qingyan-music-player/)
- 架构设计：[docs/architecture.md](./docs/architecture.md)
- 插件开发指南：[docs/developer/plugins.md](./docs/developer/plugins.md)

## 许可证

MIT

---

## 版本变更日志

> 当前版本 **2.5.33**；2.1 起的完整记录见 [CHANGELOG.md](./CHANGELOG.md)，下方仅保留 2.0 重构摘要。

### v2.0.0-alpha (2026-08)

**全新重构版本，重大架构升级。**

- **新增** 自研插件沙盒架构，支持权限隔离与生命周期管理
- **新增** 内置插件：播放统计（StatsPlugin）、断点续播（ResumePlugin）
- **新增** 10段均衡器（EQ），支持 8 种预设（默认/重低音/高音/摇滚/流行/古典/爵士/人声）
- **新增** 跨淡入跨淡出（Crossfade）播放
- **新增** 状态栏歌词浮动条，支持毫秒级高精度同步（LyricSyncEngine）
- **新增** 歌词样式自定义：3 种字体大小、5 种文本颜色、3 种滚动速度
- **新增** 迷你浮动播放器窗口（始终置顶，可拖拽）
- **新增** 系统通知栏（NotificationBar），支持展开/收起模式
- **新增** 频谱可视化（SpectrumVisualizer，Canvas 2D）
- **新增** LRC 歌词文件自动加载与解析
- **新增** 音量标准化与启动自动扫描音乐文件夹选项
- **新增** 记住最后播放位置（可配置恢复阈值）
- **新增** 系统托盘，支持播放控制（上一首/播放暂停/下一首）
- **新增** 文件关联支持（mp3/flac/wav/ogg/m4a/aac/wma/opus/lrc）
- **新增** 单实例锁，防止重复启动
- **新增** 自动更新框架（electron-updater）
- **优化** 全量迁移至 TypeScript 5.5 + React 18
- **优化** IPC 通信层全面加固（contextBridge 安全桥接）
- **新增** 全局快捷键（Ctrl/Cmd+1~6）：播放暂停、上一首、下一首、静音、音量加减

---

## 功能列表

### 播放核心

| 功能 | 说明 |
|------|------|
| 播放/暂停 | 底部控制栏与通知栏均可操作 |
| 上一首 / 下一首 | 队列驱动，支持自动连播 |
| 进度拖动 | 底部进度条实时 seek |
| 音量调节 | 滑块 + 静音切换 |
| 均衡器（EQ） | 10 段频段，8 种预设，实时调节 |
| 跨淡入淡出 | 歌曲切换时平滑过渡；mpv 引擎下以「曲尾淡出 + 曲头淡入」音量包络实现（按播放位置驱动、暂停冻结、seek 后重算、不改变 UI 音量），与 WASAPI 独占 / 直通档互斥 |
| 音量标准化 | 统一不同歌曲的响度 |
| 断点续播 | 记住播放位置，下次打开时提示恢复 |

### 音乐库管理

| 功能 | 说明 |
|------|------|
| 文件夹扫描 | 递归扫描指定目录下的音频文件；多目录逐个扫描，带进度、可随时取消，单个目录失败不影响其余 |
| 实时同步 | 文件系统监听：新增 / 修改 / 删除后自动更新曲库，默认端到端 100ms 内生效 |
| 支持的格式 | MP3 / FLAC / WAV / OGG / M4A / AAC / WMA / Opus / APE / DSF / DFF / AIFF / ALAC / MKA / M4B / AIF / AIFC / OGA / WV / TAK / TTA / MPC / CAF / AC3 / DTS（25 种，安装时注册文件关联；设置页可设为默认音频播放器） |
| 本地存储 | IndexedDB（Dexie.js）持久化元数据，万首级曲库增量入库、分批校验 |
| 搜索与筛选 | 按标题 / 歌手 / 专辑搜索，可按文件夹、艺术家、流派、年份等条件叠加筛选 |
| 按文件夹查看 | 只看某个音乐文件夹（含子目录）下的歌曲，未归入任何文件夹的导入歌曲单独成组 |
| 失效条目清理 | 磁盘文件已删除 / 改名的条目在列表标注「文件缺失」，可右键单条移除或批量预检清理，只删记录不动文件 |
| 去重与时长探测 | 扫描与补时长后不自动去重（同名不同格式如 MP3 / WAV 均保留），去重需在音乐库设置中按名称 + 时长预检后确认删除；时长缺失的歌曲可一键重探。探测采用「纯头部估算 → 随包 mpv 兜底」，结果按「路径 + 修改时间」持久化缓存，跨扫描 / 跨重启不重复探测 |
| 内嵌封面 | 扫描时自动提取 ID3v2 APIC / FLAC PICTURE / MP4 covr / APEv2 / WMA 内嵌封面并落盘缓存；封面解析优先级为「同名图片 > 目录封面（cover/folder/front/album 等）> 内嵌封面」，均按大小写不敏感匹配磁盘真实路径 |
| CUE 分轨 | 扫描 / 导入 `.cue` 分轨表（支持 UTF-8 BOM / UTF-16 / GB18030 与多 FILE），生成虚拟曲目；播放自动定位分轨区间、进度条按分轨时长映射、到达终点自动切下一曲 |
| 自定义显示列 | 艺术家、专辑、年份、流派、码率、采样率、文件大小、发行信息等 11 列按需勾选并持久化 |
| 歌曲操作菜单 | 行内竖三点与鼠标右键统一菜单：下一首播放、添加到歌单、查看信息 / 歌词、打开所在位置 |
| 标签回填 | 全量标签分析后可把识别出的标题、艺术家、专辑等信息回填到曲库 |
| 版权与签约 | 为歌曲登记版权记录（管理机构 / 登记号 / 证书文件 / 链接 / 文本）与签约合同（平台 / 起止 / 自动续约 / 合同文件），按当前时间标注生效 / 临期 / 过期 / 长期有效 |
| 签约到期提醒 | 启动及曲库变动时扫描合同，临期 / 过期时主窗口顶部横幅提示；提前天数 1–90 天可调（默认 7 天） |
| 更新提醒 | 可选开启（默认关闭）：开启时及每次启动检查一次新版本，发现后主窗口顶部横幅提示并可跳转「关于」页；仅提醒，不下载不安装，与自动更新相互独立（下载完成后的重启安装横幅不受该开关影响） |
| 侵权取证 | 编辑面板登记外部平台侵权证据（链接 / 备注 / 截图或 PDF 附件 / 处理状态），记录即时保存，删歌时连同附件回收 |
| 文件关联 | 双击音频文件直接打开并播放 |

### 歌词系统

| 功能 | 说明 |
|------|------|
| LRC 解析 | 毫秒级时间戳精度 |
| 自动加载 | 同目录同名 `.lrc` / `.txt` / `.md` 歌词自动探测（按磁盘真实存在性判定，不写入曲库 `lyricPath` 字段） |
| 状态栏歌词 | 浮动显示当前播放歌词，不遮挡主界面 |
| 样式自定义 | 字体大小（小/中/大）、颜色（5 色）、滚动速度（慢/中/快） |
| 纯音乐提示 | 无歌词时显示友好提示 |
| 歌词库 | 为歌曲手动关联或直接编辑歌词，缺失歌词一目了然 |
| 金句卡片 | 选取歌词片段生成分享卡片：静态 PNG / 动图 GIF / 实况图 / 10 秒短视频，并保存到卡片图库 |

### 可视化

| 功能 | 说明 |
|------|------|
| 频谱可视化 | Canvas 2D 实时绘制，渐变色柱状图 |
| 迷你播放器 | 悬浮小窗，独立于主窗口，始终置顶；与完整版 / 极简版共用三态聚合单按钮，左键选态、右键循环切换 |
| 桌面背景歌词 | 开启桌面背景后，当前行与下一行歌词随实时频谱铺在壁纸层，主界面在前台时自动暂停绘制 |

### 界面与个性化

| 功能 | 说明 |
|------|------|
| 主题 | 暗色 / 亮色主题切换，配色变量统一管理 |
| 极简模式 | 隐藏侧栏与工具栏，顶部提供与侧栏同源同序的「导航」下拉（覆盖全部 14 个页面）及筛选 / 排序下拉；扫描进度与错误提醒仍会显示 |
| 字体大小 | 全局字号比例可调，空态、列表与提示文案同步缩放 |
| 品牌自定义 | 应用名、图标、推荐图标预设、桌面 / 开始菜单 / 任务栏快捷方式一键同步；系统层标识 `MusicPlayer` 固定不变 |
| 封面图库 | 封面统一管理，同一封面可关联多首歌曲 |
| 艺术家主页 | 锁定艺术家与专属目录，汇总热门 / 最近歌曲与专辑 |
| 个人中心与日记 | 用户档案、终身成长档案、听歌活跃、近 7 天偏好 Top3，以及播放统计、年度回顾、听歌日记与心情记录 |

### 系统集成

| 功能 | 说明 |
|------|------|
| 系统托盘 | 右键菜单：播放/上一首/下一首/显示/迷你模式/退出 |
| 通知栏 | 右下角浮动控件，自动收起，悬停展开 |
| 自动更新 | 检测到新版本后提示下载 |
| 单实例 | 再次打开时聚焦已有窗口 |

### 插件系统

| 内置插件 | 说明 |
|----------|------|
| StatsPlugin | 记录播放次数、总时长、最常听歌曲/歌手 |
| ResumePlugin | 每秒保存播放位置，支持阈值恢复与自动恢复 |

### 设置

| 功能 | 说明 |
|------|------|
| 主题切换 | 暗色 / 亮色两种主题 |
| 音乐文件夹 | 添加 / 移除扫描目录，显示扫描进度与最后扫描时间，可随时取消或打开目录 |
| 数据治理 | 实时同步参数、清理规则与保留期、审计记录（可按快照回滚） |
| 备份与缓存 | 全量备份导出 / 安全合并导入、自动备份、清除可再生缓存 |
| 签约到期提醒 | 合同到期前提醒天数（1–90 天，默认 7 天） |
| 更新提醒 | 开启时及每次启动检查一次新版本并在顶部横幅提示（默认关闭；仅提醒不下载，不影响手动检查更新） |
| EQ 设置 | 预设一键切换 + 手动逐段调节 |
| 播放行为 | 记住位置、音量标准化、启动自动扫描 |
| 歌词样式 | 字体、颜色、滚动速度 |

---

## 快捷键

| 快捷键 | 操作 |
|--------|------|
| `Ctrl/⌘ + 1` | 播放 / 暂停 |
| `Ctrl/⌘ + 2` | 上一首 |
| `Ctrl/⌘ + 3` | 下一首 |
| `Ctrl/⌘ + 4` | 切换静音 |
| `Ctrl/⌘ + 5` | 音量 +10% |
| `Ctrl/⌘ + 6` | 音量 -10% |

---

## 使用指南

### 初次使用

1. **启动应用**：运行 `pnpm dev`（开发）或直接打开安装的程序
2. **添加音乐库**：进入「设置」→「音乐文件夹」，点击「+ 添加文件夹」，选择本地音乐目录并确认授权
3. **等待扫描**：音乐库顶部显示「第 N/M 个文件夹 · 已处理 x/y 首」，深层目录还会显示当前目录；可随时点「取消扫描」，已入库的部分保留
4. **开始播放**：在「播放」视图中点击任意歌曲

### 常用操作

**浏览歌曲**
- 左侧导航栏切换页面；极简模式下用顶部「导航」下拉切换全部 14 个页面
- 播放视图顶部搜索框可按标题/歌手/专辑过滤
- 音乐库筛选条的「文件夹」维度可只看某个音乐文件夹（含子目录），其余导入歌曲归入「其他导入」
- 点击歌曲名称即开始播放

**清理失效条目**
- 音乐库设置面板点「清理失效条目」会先预检磁盘上已不存在的条目，确认后批量移除
- 也可在列表中右键单条「移除失效条目」；两者都只删应用内记录，不会动磁盘文件

**EQ 调节**
- 进入「设置」→「均衡器」
- 选择预设或手动拖动各频段滑条
- 关闭 EQ 开关可恢复原始音质

**歌词显示**
- 确保 `.lrc` / `.txt` / `.md` 歌词文件与音频文件同名且位于同一目录（允许去 feat / 去 `-标题` 变体）
- 播放时底部浮动条自动显示当前歌词；歌词关联按磁盘真实存在性判定，歌曲详情里的「歌词路径」为空属正常
- 点击歌词条可弹出样式设置面板

**三态布局与迷你播放器**
- 底部播放栏右侧的「布局模式」单按钮按 **完整版 → 极简版 → 迷你版 → 完整版** 循环切换，左键弹出菜单可直接选任意一态，右键循环切换
- 迷你窗口的同名按钮与托盘菜单「迷你模式」也可切换；迷你窗口始终置顶，可拖拽移动

**通知栏**
- 播放歌曲后右下角自动出现通知栏
- 悬停展开，显示完整进度条和音量
- 离开后自动收起为紧凑模式
- 点赞按钮可标记喜欢的歌曲

**断点续播**
- 设置中可开启「记住最后播放位置」
- 下次打开同一首歌时，插件会提示是否从上次位置继续

---

## 已知问题

| 问题 | 说明 | 状态 |
|------|------|------|
| macOS 托盘菜单 | 原生菜单栏与自定义托盘存在兼容性差异，部分版本 macOS 上需额外配置 | 已知 |
| WMA 格式支持 | 已补齐 WMA 元数据与内嵌封面解析，并由随包 mpv 兜底播放；少数特殊编码在旧 Web Audio 引擎下会提示切换 mpv 引擎后再播放 | 已改善 |
| 自动更新 | 默认关闭；启用需运行时配置 `MUSIC_PLAYER_UPDATE_FEED_URL`（必须是 https，http 源会被拒绝）与 `MUSIC_PLAYER_ENABLE_AUTO_UPDATE=1`，且 `app-update.yml` 含 `publisherName` 才启用安装包签名校验；未签名构建会跳过校验并在日志中告警 | 已知 |
| 快捷方式写入 | 少数被组策略限制或桌面目录被重定向的环境下系统拒绝写 `.lnk`，应用会如实提示失败原因并保留原入口 | 已知 |

---

## 贡献指南

1. Fork 本仓库
2. 创建特性分支：`git checkout -b feature/my-feature`
3. 提交变更：`git commit -am 'Add some feature'`
4. 推送到分支：`git push origin feature/my-feature`
5. 提交 Pull Request
