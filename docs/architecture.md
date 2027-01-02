# 青焰音乐日记 v2.0 架构文档

## 整体架构

```
┌─────────────────────────────────────────────────────────────┐
│                    Electron Main Process                     │
│                        (src/main/)                           │
│  index 生命周期 │ windows 窗口 │ ipc 路由 │ tray 托盘           │
│  path-auth 路径授权 │ runtime 工具 │ state 共享状态            │
└─────────────────────┬───────────────────────────────────────┘
                      │ IPC (contextBridge)
┌─────────────────────▼───────────────────────────────────────┐
│                   Preload Layer                              │
│                (src/preload/index.ts)                        │
│  安全暴露：仅暴露明确定义的 API，零隐式依赖                    │
└─────────────────────┬───────────────────────────────────────┘
                      │ window.electronAPI
┌─────────────────────▼───────────────────────────────────────┐
│                    Renderer Process                          │
│                                                              │
│  ┌──────────────────────────────────────────────────────┐   │
│  │                  App Shell                            │   │
│  │  Titlebar + Sidebar + MainContent + PlayerBar         │   │
│  └────────────────────┬─────────────────────────────────┘   │
│                       │                                      │
│  ┌────────────────────▼─────────────────────────────────┐   │
│  │              Zustand State Store                      │   │
│  │  audioStore │ libraryStore │ queueStore │ uiStore     │   │
│  │              settingsStore                            │   │
│  └────────────────────┬─────────────────────────────────┘   │
│                       │                                      │
│  ┌──────────────┬─────▼──────┬──────────────┐               │
│  │  Services    │ Components │  Plugins     │               │
│  │              │            │              │               │
│  │ AudioService │ Shell      │ StatsPlugin  │               │
│  │ MusicLibrary │ PlayerView │ ResumePlugin │               │
│  │              │ LibraryView│              │               │
│  │              │ SettingsView│             │               │
│  └──────────────┴────────────┴──────────────┘               │
│                                                              │
│  ┌──────────────────────────────────────────────────────┐   │
│  │                 Plugin System                         │   │
│  │  PluginManager ─┬─ BasePlugin ── Sandboxed Execution │   │
│  │                 ├─ Manifest Validator                 │   │
│  │                 └─ Event Bus (跨插件通信)             │   │
│  └──────────────────────────────────────────────────────┘   │
└──────────────────────────────────────────────────────────────┘
```

## 分层原则

### 1. Main Process（主进程）
- **职责**：系统级操作（窗口、文件、托盘、更新）
- **模块**：`index.ts` 生命周期与全局快捷键 / `windows.ts` 窗口创建 /
  `ipc.ts` IPC 路由 / `tray.ts` 系统托盘 / `path-auth.ts` 路径授权 /
  `runtime.ts` 环境与路径工具 / `state.ts` 窗口与托盘共享状态
- **不包含**：任何业务逻辑或 UI 代码
- **边界**：通过 IPC 与渲染进程通信

### 2. Preload（预加载）
- **职责**：安全桥接，最小化暴露面
- **原则**：只暴露渲染进程需要的 API，不暴露 `require`/`import`

### 3. Renderer（渲染进程）

#### types/ — 类型层
所有共享的 TypeScript 接口和类型定义，无运行时代码

#### stores/ — 状态层
Zustand store，每个 store 负责一个业务域的状态
- `audioStore`：播放状态、EQ、音量
- `libraryStore`：歌曲/艺术家/专辑数据
- `queueStore`：播放队列
- `uiStore`：UI 交互状态（tab、搜索、布局）
- `settingsStore`：用户设置

#### services/ — 服务层
纯业务逻辑，无 UI 依赖
- `AudioService`：Web Audio API 封装
- `MusicLibrary`：IndexedDB (Dexie) 封装
- `playStats`：播放统计核心服务（累计次数 / 时长 / 每曲 / 艺人，持久化 `plugin:stats.stats`）。
  艺人中心、歌曲详情、播放统计面板、智能歌单「最近播放」、日记成长迁移共 5 处核心模块依赖它，
  因此统计不随插件开关启停；`StatsPlugin` 退化为展示 / 扩展薄壳并标记 `core: true`（不可停用）

#### components/ — UI 层
React 组件，按功能分组
- `layout/`：全局布局（Shell、Titlebar、Sidebar、PlayerBar）
- `views/`：页面级视图（Player、Playlist、Library 等）
- `mini/`：迷你播放器组件

#### hooks/ — 复用逻辑层
可复用的 React Hooks（如迷你播放器拖拽、音频状态同步）
- `useMusicFolderDrop`：音乐文件夹区「拖曳添加」共用逻辑（设置页 / 音乐库设置面板）——外拖文件夹经 `fs:prepare-dropped-directory` 预检并签发一次性令牌，仍需用户确认授权；外拖音频文件经 `fs:prepare-dropped-audio-files` 校验并做会话级授权后直接导入；应用内拖拽（`dataTransfer.types` 无 `Files`）自动忽略
- `usePluginEvent`：UI 以 `ui` 身份订阅插件事件总线（如 `plugin:configChanged`）
- `usePlayStatsVersion`：订阅核心播放统计版本（`useSyncExternalStore`），驱动统计面板实时刷新

#### plugins/ — 插件层
插件机制（沙箱提供误用防护，不是进程 / 上下文级安全隔离边界，详见开发者文档信任模型）
- `interfaces.ts`：契约定义（API 版本、状态、系统事件、权限、清单）
- `sandbox.ts`：误用防护（命名空间存储与键索引、定时器追踪与回收、受限 DOM 创建与 URL 守卫）
- `PluginBase.ts`：生命周期基类（钩子、配置 Schema 校验、事件便捷方法、`hasPermission`）
- `PluginManager.ts`：管理器（单例；注册 / 依赖拓扑与兼容性门禁 / 生命周期 / 事件总线 / 状态订阅 / 上下文自动注入 / 运行期资源回收）
- `manifest.ts`：清单验证、依赖解析、版本范围兼容性检查
- `PluginContext.ts`：宿主上下文工厂（按权限裁剪只读 `AudioBridge` 与续播控制，按插件追踪音频桥订阅）
- `AudioBridge.ts`：播放核心只读桥（冻结快照 + 订阅，无控制方法）
- `hostEvents.ts`：宿主事件桥（播放 / 队列 / 曲库 / 设置 / 日记 → 插件事件总线）
- `registry.ts`：随包插件自动发现（`import.meta.glob('./*Plugin.ts')`）与安装 / 重装入口
- `pluginDataTransfer.ts`：插件配置 / 沙盒数据 JSON 导出与安全合并导入
- `../utils/pluginStorageIndex.ts`：插件存储键前缀索引（外部直接写入需 `syncPluginStorageKey` 登记）
- 各插件实现（`StatsPlugin` / `ResumePlugin` / `SpectrumBackgroundPlugin`）

完整开发指南见 [developer/plugins.md](./developer/plugins.md)。

#### parsers/ — 解析器
文件格式解析（LRC歌词等）

#### utils/ — 工具层
无状态纯函数

### 4. config/ — 配置层
环境分离配置，通过 `loadConfig(env)` 加载

### 5. tests/ — 测试层
- `setup.ts`：全局测试设置
- `unit/`：单元测试
- `e2e/`：E2E 测试（Playwright）

## 模块间通信

| 场景 | 机制 |
|------|------|
| 组件 ↔ 状态 | Zustand store（响应式订阅） |
| 组件 ↔ 服务 | 直接调用 Service 实例方法 |
| 插件 ↔ 插件 | 事件总线（`PluginManager.broadcast`，广播到该事件的全部订阅者） |
| 宿主 → 插件 | 事件桥（`hostEvents.connectPluginHostEvents`，`sourceId = 'host'`） |
| 渲染 ↔ 主进程 | window.electronAPI（IPC） |
| 插件 ↔ 播放核心 | `PluginAppContext`（`setContextFactory` 按权限裁剪后自动注入） |

## 插件开发规范

```
新建插件流程：
1. src/renderer/plugins/ 下创建 XxxPlugin.ts
2. 继承 BasePlugin，实现生命周期钩子（onLoad / onEnable / onDisable / onUninstall）
3. 声明 permissions、configSchema（以及按需的 emits / dependencies）
4. 以 *Plugin.ts 命名并导出 BasePlugin 子类即可：registry.ts 自动发现注册，宿主自动注入按权限裁剪的上下文
5. 编写 tests/unit/xxxPlugin.test.ts（参考 tests/unit/pluginMechanism.test.ts）
```

关键边界：插件实现不得直接 import `stores/` / `services/`；只读音频能力走 `AudioBridge`，宿主变化走 `SystemEvent`；未声明 `read:audio` / `control:audio` 时对应能力被上下文工厂拒绝。详见 [developer/plugins.md](./developer/plugins.md)。
