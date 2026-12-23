# 青焰音乐日记 v2.5.5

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
| 音频引擎 | mpv（随包内置子进程）+ ffmpeg（时长探测 / 转码） |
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
│       │   └── registry.ts       # 内置插件注册表
│       ├── parsers/              # 解析器
│       └── utils/                # 工具函数
├── config/                       # 多环境配置
│   ├── index.ts                  # 配置加载器
│   ├── dev.ts                    # 开发环境
│   ├── prod.ts                   # 生产环境
│   └── test.ts                   # 测试环境
├── tests/                        # 测试
│   ├── setup.ts                  # 测试全局设置
│   └── unit/                     # 单元测试
├── docs/                         # 文档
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

## 插件开发

创建新插件只需三步：

```typescript
// 1. 继承 BasePlugin
import { BasePlugin } from '@/plugins/PluginBase'

class MyPlugin extends BasePlugin {
  constructor() {
    super({
      id: 'my-plugin',
      name: '我的插件',
      version: '1.0.0',
      description: '功能描述',
      author: '作者',
      permissions: ['read:audio'],
    })
  }

  async onLoad()    { /* 初始化 */ }
  async onEnable()  { /* 绑定事件 */ }
  async onDisable() { /* 清理 */ }
}

// 2. 在 registry.ts 中注册
import { PluginManager } from '@/plugins/PluginManager'
pm.register(new MyPlugin())
```

## 文档

- 用户文档（使用指南 / 常见问题 / 隐私声明 / 版本记录）：[打开文档站](https://cyanflame123git123hub.github.io/qingyan-music-player/)
- 架构设计：[docs/architecture.md](./docs/architecture.md)

## 许可证

MIT

---

## 版本变更日志

> 当前版本 **2.5.5**；2.1 起的完整记录见 [CHANGELOG.md](./CHANGELOG.md)，下方仅保留 2.0 重构摘要。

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
| 跨淡入淡出 | 歌曲切换时平滑过渡 |
| 音量标准化 | 统一不同歌曲的响度 |
| 断点续播 | 记住播放位置，下次打开时提示恢复 |

### 音乐库管理

| 功能 | 说明 |
|------|------|
| 文件夹扫描 | 递归扫描指定目录下的音频文件 |
| 支持的格式 | MP3 / FLAC / WAV / OGG / M4A / AAC / WMA / Opus |
| 本地存储 | IndexedDB（Dexie.js）持久化元数据 |
| 搜索过滤 | 按标题、歌手、专辑实时搜索 |
| 文件关联 | 双击音频文件直接打开并播放 |

### 歌词系统

| 功能 | 说明 |
|------|------|
| LRC 解析 | 毫秒级时间戳精度 |
| 自动加载 | 同目录同名 `.lrc` 文件自动识别 |
| 状态栏歌词 | 浮动显示当前播放歌词，不遮挡主界面 |
| 样式自定义 | 字体大小（小/中/大）、颜色（5 色）、滚动速度（慢/中/快） |
| 纯音乐提示 | 无歌词时显示友好提示 |

### 可视化

| 功能 | 说明 |
|------|------|
| 频谱可视化 | Canvas 2D 实时绘制，渐变色柱状图 |
| 迷你播放器 | 悬浮小窗，独立于主窗口，始终置顶 |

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
| 音乐文件夹 | 添加 / 移除扫描目录 |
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
2. **添加音乐库**：进入「设置」→「音乐文件夹」，点击「+ 添加文件夹」，选择本地音乐目录
3. **等待扫描**：扫描完成后音乐库自动加载到播放列表
4. **开始播放**：在「播放」视图中点击任意歌曲

### 常用操作

**浏览歌曲**
- 左侧导航栏切换「播放」「歌单」「音乐库」「歌词」「设置」
- 播放视图顶部搜索框可按标题/歌手/专辑过滤
- 点击歌曲名称即开始播放

**EQ 调节**
- 进入「设置」→「均衡器」
- 选择预设或手动拖动各频段滑条
- 关闭 EQ 开关可恢复原始音质

**歌词显示**
- 确保 `.lrc` 歌词文件与音频文件同名且位于同一目录
- 播放时底部浮动条自动显示当前歌词
- 点击歌词条可弹出样式设置面板

**迷你播放器**
- 点击侧边栏底部 ◉ 按钮打开迷你窗口
- 迷你窗口始终置顶，可拖拽移动
- 托盘菜单中的「迷你模式」可切换显示/隐藏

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
| 大库扫描性能 | 音乐文件夹超过 5000 首时扫描耗时较长，UI 会有短暂卡顿 | 已知 |
| WMA 格式支持 | 部分 WMA 编码文件元数据读取异常，播放可能失败 | 已知 |
| 自动更新 | 需配置 `MUSIC_PLAYER_UPDATE_FEED_URL` 环境变量，默认开发环境不启用 | 已知 |
| 亮色主题未完整适配 | 部分组件在亮色主题下样式存在偏差，暗色主题为首选 | 已知 |

---

## 贡献指南

1. Fork 本仓库
2. 创建特性分支：`git checkout -b feature/my-feature`
3. 提交变更：`git commit -am 'Add some feature'`
4. 推送到分支：`git push origin feature/my-feature`
5. 提交 Pull Request
