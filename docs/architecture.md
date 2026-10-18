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

#### components/ — UI 层
React 组件，按功能分组
- `layout/`：全局布局（Shell、Titlebar、Sidebar、PlayerBar）
- `views/`：页面级视图（Player、Playlist、Library 等）
- `mini/`：迷你播放器组件

#### hooks/ — 复用逻辑层
可复用的 React Hooks（如迷你播放器拖拽、音频状态同步）

#### plugins/ — 插件层
沙盒化功能模块
- `interfaces.ts`：契约定义
- `sandbox.ts`：隔离环境
- `PluginBase.ts`：生命周期基类
- `PluginManager.ts`：管理器（单例）
- `manifest.ts`：清单验证
- 各插件实现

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
| 插件 ↔ 插件 | 事件总线（PluginManager.broadcast） |
| 渲染 ↔ 主进程 | window.electronAPI（IPC） |
| 插件 ↔ 主进程 | 通过 `_app` 引用（由 PluginManager.injectApp） |

## 插件开发规范

```
新建插件流程：
1. src/renderer/plugins/ 下创建 XxxPlugin.ts
2. 继承 BasePlugin，实现 4 个生命周期钩子
3. 声明 permissions 和 capabilities
4. 在 registry.ts 中注册
5. 编写 tests/unit/xxxPlugin.test.ts
```
