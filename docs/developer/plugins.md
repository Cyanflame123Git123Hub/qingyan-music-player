# 插件开发指南

本文面向希望为「青焰音乐日记」编写内置或实验性插件的开发者，说明插件机制的全部契约、权限边界、生命周期、事件、配置与测试方式。

> 插件系统当前版本：`PLUGIN_API_VERSION = '2.0.0'`（`src/renderer/plugins/interfaces.ts`）、只读音频桥 `AUDIO_BRIDGE_VERSION = 1`（`src/renderer/plugins/AudioBridge.ts`）。

## 1. 设计目标与边界

插件机制遵循三条硬约束：

1. **边界隔离**：插件只能通过版本化接口契约与播放器交互，不得直接 import `stores/`、`services/` 等核心模块（`PluginContext.ts` 与 `hostEvents.ts` 属于宿主胶水层，负责把核心能力按权限注入给插件；该约束由 `tests/unit/pluginMechanism.test.ts` 对 `plugins/` 目录做静态守护）。
2. **故障隔离**：插件生命周期钩子超时（3 秒）或抛错、事件回调抛错、定时器回调抛错都会被隔离并记录，不会中断播放或拖垮渲染进程。
3. **最小权限**：`manifest.permissions` 未声明的权限一律视为无权限；宿主按权限裁剪注入的上下文。

**信任模型（重要）**：

- 插件以源码形式与宿主一起打包进**同一个渲染进程、同一个 JS 上下文**，没有签名校验，也没有 iframe / Worker / 独立进程隔离；宿主无法拦截插件直接访问 `localStorage`、`window`、`document` 或动态 `import()`。
- `sandbox.ts` 是**误用防护**而非安全边界：命名空间存储、定时器追踪与清理、DOM 标签白名单只能降低误用与资源泄漏风险，无法阻止恶意插件绕过 `sandbox` 调用浏览器 API。
- `PluginContext` 的权限裁剪同样用于贯彻最小权限、防止误用宿主能力，不是对恶意代码的强制隔离。
- 因此当前机制只适用于**内置或经过代码审查的可信插件**。若未来接入第三方插件，必须补充签名 / 权限授予 / 独立进程或 Worker 隔离等能力，不能把"声明了权限"当作安全保证。

插件目录（`src/renderer/plugins/`）文件分工：

| 文件 | 职责 |
|---|---|
| `interfaces.ts` | 契约定义：`PLUGIN_API_VERSION`、`PluginStatus`、`SystemEvent`、`PluginPermission`、`PluginManifest`、权限中文名 |
| `PluginBase.ts` | 插件基类：生命周期钩子、配置管理、事件便捷方法、`hasPermission`、`getSnapshot` |
| `PluginManager.ts` | 注册 / 加载 / 启用 / 禁用 / 卸载、依赖与兼容性门禁、事件总线、状态订阅、上下文自动注入 |
| `manifest.ts` | 清单校验、依赖拓扑排序、版本范围兼容性检查 |
| `PluginContext.ts` | 宿主上下文工厂：按权限裁剪 `AudioBridge` 与 `resumeFromPosition` |
| `AudioBridge.ts` | 播放核心只读桥：冻结快照 + 事件订阅（无任何播放控制方法） |
| `hostEvents.ts` | 宿主事件桥：把播放 / 队列 / 曲库 / 设置 / 听歌日记变化广播为 `SystemEvent` |
| `sandbox.ts` | 沙盒：命名空间存储、定时器追踪与异常隔离、受限 DOM 创建 |
| `registry.ts` | 随包插件自动发现（`import.meta.glob('./*Plugin.ts')`）与安装 / 重装入口；受 CSP 与信任模型约束，运行期不加载外部 JS 插件包 |
| `StatsPlugin.ts` / `ResumePlugin.ts` / `SpectrumBackgroundPlugin.ts` | 内置插件实现 |

## 2. 快速开始

### 2.1 编写插件

```ts
// src/renderer/plugins/HelloPlugin.ts
import { BasePlugin } from './PluginBase'
import { SystemEvent } from './interfaces'

export class HelloPlugin extends BasePlugin {
  private _unsub: (() => void) | null = null

  constructor() {
    super({
      id: 'hello',
      name: '示例插件',
      version: '1.0.0',
      description: '演示权限、事件与配置的示例插件',
      author: 'Your Name',
      icon: '👋',
      permissions: ['read:audio'],
      capabilities: ['main.view'],
      // 需要向其他插件广播事件时，必须在 manifest.emits 显式声明，否则会被事件总线丢弃
      emits: [SystemEvent.AUDIO_PAUSE],
      // 核心插件：数据被宿主核心模块依赖时声明，设置页禁止停用
      // core: true,
      configSchema: {
        greetOnPause: { type: 'boolean', default: true, label: '暂停时记录日志' },
      },
    })
  }

  async onLoad(): Promise<void> {
    // 读取配置（缺省回落 schema 默认值）
    this.getConfig<boolean>('greetOnPause', true)
  }

  async onEnable(): Promise<void> {
    if (!this.getConfig<boolean>('greetOnPause', true)) return
    // 只读音频桥：订阅暂停事件，回调经核心逐监听器隔离
    this._unsub = this._app?.audio.onPause(() => {
      const snap = this._app?.audio.getSnapshot()
      this.sandbox.storage.set('lastPausedAt', Date.now())
      this.emit(SystemEvent.AUDIO_PAUSE, { title: snap?.song?.title ?? null })
    }) ?? null
  }

  async onDisable(): Promise<void> {
    // 必须退订；沙盒定时器在 cleanup 时统一清理，但事件订阅需自行释放
    this._unsub?.()
    this._unsub = null
  }
}
```

### 2.2 注册插件

随包插件无需手动维护清单：在 `src/renderer/plugins/` 下新增 `XxxPlugin.ts` 并导出 `BasePlugin` 子类后，`registry.ts` 会通过 `import.meta.glob('./*Plugin.ts', { eager: true })` 自动发现并在启动时注册；设置页据此展示、启用 / 停用、移除或重新安装（`uninstalledPlugins` 持久化跳过的插件可通过「重新安装」恢复）。

```ts
// src/renderer/plugins/HelloPlugin.ts —— 导出 BasePlugin 子类即可被自动发现
export class HelloPlugin extends BasePlugin { /* ... */ }
```

运行期动态注册仍可调用 `PluginManager.getInstance().register(new MyPlugin())` 或 `await pm.install(new MyPlugin())`；但**外部 JS 插件包安装不在当前能力范围**：渲染进程 CSP 禁止 `unsafe-eval` / 远程脚本，且按 B1 信任模型插件与宿主同上下文、无签名与隔离，需先补齐签名 / 权限授予 / 隔离后才能扩展外部加载器。

`useAppBootstrap` 在调用 `registerBuiltinPlugins` 之前会先执行 `pm.setContextFactory(...)`，因此注册时宿主会自动按权限裁剪并注入 `PluginAppContext`；动态注册/安装的插件只要工厂已设置也会自动注入。

## 3. Manifest 规范

```ts
interface PluginManifest {
  id: string                       // 必填，/^[a-z][a-z0-9-]{1,62}$/（小写字母开头，可含数字和连字符；host / ui 为事件总线保留标识，禁止使用）
  name: string                     // 必填，展示名
  version: string                  // 必填，建议 semver（X.Y.Z），不符合时产生警告
  description: string              // 必填，设置页会展示
  author: string                   // 必填
  icon?: string                    // 可选，展示用 emoji / 文本
  permissions?: PluginPermission[] // 可选，权限声明（非数组会被校验拒绝）
  dependencies?: Record<string, string> // 可选，依赖插件 id → 版本范围
  capabilities?: string[]          // 可选，能力标签（如 'main.view' / 'settings.panel' / 'ui.background'）；当前仅作元数据，宿主暂无消费方
  core?: boolean                   // 可选，true = 核心插件：数据被宿主核心模块依赖，设置页禁止停用
  emits?: SystemEvent[]            // 可选，允许广播的事件白名单；未声明的 emit 会被事件总线丢弃
  configSchema?: Record<string, { type: string; default: unknown; label: string; min?: number; max?: number; step?: number }>
}
```

校验规则见 `manifest.validateManifest`：

- 必填字段为空 → 注册失败；
- `id` 不符合正则 → 注册失败；`id` 为 `host` / `ui`（宿主与界面的事件总线保留来源标识）→ 注册失败；
- `permissions` 非数组 → 注册失败；未知权限值 → 警告；
- `dependencies` 非对象 → 注册失败；键/值不是字符串 → 注册失败；
- `emits` 非数组 → 注册失败；未知事件名 → 警告；
- `version` 不符合 `X.Y.Z` → 仅警告，不阻止注册。

## 4. 权限

权限常量与中文说明定义在 `interfaces.ts`（`PluginPermission` / `PLUGIN_PERMISSION_LABELS`）：

| 权限 | 说明 | 运行时执行点 |
|---|---|---|
| `read:audio` | 读取播放状态与订阅音频事件 | `PluginContext`：未声明时注入「拒绝型」`AudioBridge`，`getSnapshot()` 恒返回空快照，所有 `onXxx` 订阅永不回调并记录警告 |
| `control:audio` | 通过宿主执行续播定位（`resumeFromPosition`） | `PluginContext`：未声明时调用返回 `false` 并记录警告 |

仅保留已在宿主落地执行点的权限；新增权限须同时在 `PluginPermission`、`PLUGIN_PERMISSION_LABELS` 与 `PluginContext` / 宿主 API 中实现校验，否则 `validateManifest` 会将未知权限记为警告。插件内可用 `this.hasPermission(PluginPermission.READ_AUDIO)` 判断已声明权限。设置页会读取 `getAllPlugins()` 返回的权限列表并展示中文说明。

内置插件现状：`resume` 声明 `read:audio + control:audio`；`spectrum-background` 只封装效果参数，不读取音频（权限为空）；`stats` 为核心插件，计数已交给核心服务，自身不声明音频权限。

## 5. 生命周期与状态

```
REGISTERED ──load()──▶ LOADED ──enable()──▶ ENABLED ──disable()──▶ DISABLED
    │                    │                     │                       │
    └──校验失败/抛错──────┴──▶ ERROR ◀────────┘                       │
                                                                     │
UNINSTALLED ◀──uninstall()──────────────────────────────────────────┘
```

钩子与执行语义：

| 钩子 | 触发时机 | 说明 |
|---|---|---|
| `onLoad()` | `pm.load(id)` / 首次 `enable` 前 | 读取持久化数据、初始化内部状态；失败进入 `ERROR` |
| `onEnable()` | 启用时（依赖先启用） | 订阅音频 / 事件、启动定时器；失败进入 `ERROR` 且不写入启用白名单 |
| `onDisable()` | 禁用时（依赖方先禁用） | 退订事件、清理定时器；管理器还会兜底回收沙盒定时器、事件总线订阅与通过上下文建立的音频桥订阅；再次启用不会重复执行 `onLoad` |
| `onUninstall()` | 卸载时 | 清理插件数据（沙盒 `storage.clear()`）；卸载后事件订阅由管理器兜底移除 |
| `onDestroy()` | 应用销毁时 | 释放资源；管理器随后清理沙盒与事件总线 |

状态同步：`PluginManager` 在每次状态变化时同步更新插件实例的 `plugin.status` / `plugin.error`（`BasePlugin.getSnapshot()` 可读取），并通过 `onStateChange` 通知设置页刷新。生命周期钩子超时时间为 3000ms，超时会记 `ERROR` 并返回失败。

`enable()` 的细节：

- `LOADED` / `DISABLED` 状态直接进入 `onEnable`；`ERROR` 状态会重新走 `load`（用于「重试」）；
- 任一依赖启用失败时，当前插件不会启用，错误原因会记录为 `Dependency "xxx" failed to enable: ...`；
- 启停与失败兜底：停用、启用失败、加载失败、生命周期取消、卸载、销毁路径都会统一回收运行期资源（关闭沙盒定时器追踪、清理事件总线订阅与经上下文建立的音频桥订阅），不依赖插件 `onDisable` / `onUninstall` 自觉清理；其中卸载还会无条件清理该插件的沙盒存储（`plugin:{id}.*`），销毁则保留存储数据。卸载 / 销毁会关闭沙盒（`sandbox.close()`），此后迟到的超时钩子再调用 `timers` / `storage` 会被拒绝，避免清理完成后重新注册定时器或写回孤立数据；再次启用会重新打开定时器追踪。插件仍应在 `onDisable` 中主动退订，管理器兜底只作最后防线。

`core` 与销毁语义：

- `manifest.core === true` 的插件（当前只有 `stats`）被 `disable()` / `uninstall()` 拒绝，返回 `{ ok: false, error }`；设置页复选框禁用并展示「核心」徽标；
- `restoreEnabled()` 启动恢复时**始终启用** `core` 插件，不依赖历史启用白名单（首次安装或旧版升级后白名单未包含时也会自动启用；若旧版曾手动停用统计插件，升级后会被强制启用）；
- 应用销毁（`destroy()`）时对所有插件强制走 `onDisable` 与 `onDestroy` 清理，但**不写盘**且结束后原样回写启用白名单——销毁不代表用户改变了启用选择。此前实现会在销毁时把白名单写成空数组，导致 StrictMode 双挂载 / 刷新后插件全部不再启用（已修复并有回归测试）；
- `restoreEnabled()` 每次启动都会重新读取持久化白名单，因此内存集合被清空（单例重置 / 销毁后重挂载）也能正确恢复；
- 生命周期代际令牌（`_lifecycleEpoch`）：`restoreEnabled()` / `destroy()` 开始时递增，进行中的 `load` / `enable` 在每次 `await` 后检查代际，发现已过期立即中止（不计入启用白名单）；若 `onEnable` 在销毁后才返回成功，仍会调用 `onDisable` 回收其建立的外部订阅（即使注册表已清空），避免 StrictMode 双挂载时恢复流程在 `destroy()` 之后继续启用已销毁实例。

移除与重新安装：

- 非核心插件可被 `uninstall(id)` 移除：清理订阅 / 沙盒 / 订阅的数据，并把 id 写入持久化 `uninstalledPlugins`；`register()` 会拒绝已移除插件，须走 `pm.install(plugin)`（清除移除标记 → 注册 → 自动启用）；`install()` 返回 `{ ok, installed, enabled, error? }`，注册成功但启用失败时为 `ok=false / installed=true / enabled=false`，插件保留在 ERROR 态可重试；
- `registry.ts` 的 `registerBuiltinPlugins(pm)` 会跳过已移除的内置插件；`installBuiltinPlugin(pm, id)` 用于重新安装；设置页提供「移除（二次确认）」与「已移除的内置插件 → 重新安装」入口。

## 6. 依赖与版本兼容

`dependencies` 的值为版本范围，支持：

- `*` 或空字符串：任意版本；
- `^1.2.3`：主版本相同且不低于目标；
- `~1.2.3`：主次版本相同且不低于目标（可省略 patch）；
- `>=` / `>` / `<=` / `<` / `=` 与精确版本 `1.2.3`。

加载前会执行版本兼容性门禁（`checkPluginCompatibility`）：缺失依赖、版本不满足、依赖环都会**拒绝加载**并记 `ERROR`，不会静默继续。依赖按拓扑顺序加载与启用；依赖加载失败会向上传播。禁用某个插件时，会先禁用所有依赖它的插件。`PluginManager.restoreEnabled()` 在存在坏插件导致拓扑排序失败时会降级为逐个恢复，避免一个坏插件阻断其余插件的恢复。

## 7. 应用上下文（PluginAppContext）

宿主通过 `PluginContext.createPluginContextFactory` 为每个插件按权限生成上下文：

| 字段 | 类型 | 说明 |
|---|---|---|
| `audio` | `AudioBridge` | 只读音频桥；未声明 `read:audio` 时为拒绝型实现 |
| `resumeFromPosition(songPath, position)` | `(string, number) => boolean` | 仅声明 `control:audio` 可用；由宿主检查「记住最后播放位置」用户开关与当前曲目后执行 seek |
| `getSpectrumMode()` | `() => string` | 可选；读取当前可视化模式（避免插件直接依赖 `uiStore`） |
| `$pluginManager` | `PluginEventBus` | 事件总线（`on / emit / off` 的底层实现） |
| `$dispose()` | `() => void` | 宿主内部使用：回收上下文注入的音频桥订阅，停用 / 卸载 / 销毁时由管理器调用；插件无需主动调用 |

### 7.1 AudioBridge 只读契约

| 成员 | 说明 |
|---|---|
| `version` | 契约版本号（`AUDIO_BRIDGE_VERSION`） |
| `getSnapshot()` | 返回冻结快照：`song / currentTime / duration / isPlaying / volume / isMuted / buffering`；`song` 为冻结副本，插件改写不会回写核心 |
| `onPlay(cb)` / `onPause(cb)` | 返回退订函数；播放 / 暂停回调 |
| `onEnded((song) => void)` | 回调参数为**刚结束歌曲**的冻结副本（避免在回调内读快照拿到下一首） |
| `onTimeUpdate((currentTime, duration) => void)` | 进度更新（高频，回调内避免重计算） |
| `onBuffering((buffering) => void)` / `onError((message) => void)` | 缓冲与错误通知 |

桥对象本身已 `Object.freeze`，**不暴露** `load / play / pause / seek / setVolume / destroy` 等控制方法。所有订阅统一透传核心的逐监听器 try/catch 隔离：某个插件回调抛错不会影响其他订阅者与播放链路。每个插件经上下文拿到的音频桥会按插件追踪其 `onPlay / onPause / onEnded / onTimeUpdate / onBuffering / onError` 订阅：插件调用返回的退订函数可随时退订，漏退订时管理器会在停用 / 卸载 / 销毁时兜底回收，避免监听器跨启用周期叠加。

## 8. 事件总线

### 8.1 插件内使用

```ts
// 订阅（同一事件可被多个插件同时订阅）
const handler = (data: unknown) => { /* ... */ }
this.on(SystemEvent.DIARY_POST_SAVED, handler)

// 广播给所有订阅该事件的插件
this.emit(SystemEvent.DIARY_POST_SAVED, { count: 1 })

// 退订（务必在 onDisable 中调用，或依赖卸载时的兜底清理）
this.off(SystemEvent.DIARY_POST_SAVED, handler)
```

事件总线语义（`PluginManager`）：

- `subscribe(pluginId, event, handler)` 以事件名为键登记订阅（未知事件名会被拒绝），**广播会送达该事件的全部订阅者**；
- 插件从 `PluginAppContext.$pluginManager` 拿到的是**身份绑定**的总线：`broadcast / subscribe / unsubscribe` 忽略传入的 sourceId / pluginId，固定使用本插件 manifest id，无法经上下文伪造宿主或其他插件来源，也保证卸载时 `_removeSubscriptionsBy` 能清理其订阅；
- `broadcast(sourceId, event, data)` 先校验事件类型与来源：仅 `sourceId = 'host'` 或已在注册表且 `manifest.emits` 显式声明该事件的插件可广播，否则丢弃并记录警告；随后遍历订阅者副本逐个 try/catch，单个回调异常只记警告，不影响其他订阅者（该约束针对正常插件 API 路径，不构成对同上下文恶意代码的安全边界）；
- `unsubscribe(pluginId, event, handler)` 精确移除某个订阅；`uninstall` 时自动清理该插件的全部订阅；
- `hasSubscribers(event)` 可用于高频路径短路；`pm.emit(event, data)` 是宿主广播入口（`sourceId = 'host'`）。

### 8.2 系统事件

| 事件 | 触发源 | 负载（`data`） |
|---|---|---|
| `app:ready` | 宿主（启用状态恢复完成后） | `{ timestamp: number }` |
| `audio:play` | 宿主（`audioStore.isPlaying` 变为 true） | `{ song: { path, title, artist } \| null }` |
| `audio:pause` | 宿主 | 同上 |
| `audio:songChanged` | 宿主（当前曲目 path 变化） | `{ song: { path, title, artist, album, duration } }` |
| `queue:changed` | 宿主 | `{ count: number, currentIndex: number }` |
| `library:updated` | 宿主（歌曲 Map 被替换） | `{ count: number }` |
| `settings:changed` | 宿主（设置字段变化） | `{ keys: string[] }`（只广播字段名，不广播值） |
| `diary:recorded` | 宿主（每日听歌记录更新） | `{ date, playCount, totalListenSeconds }` |
| `diary:postSaved` | 宿主（手动日记新增 / 编辑 / 删除） | `{ count, date, mood }` |
| `plugin:configChanged` | 宿主（`pm.updatePluginConfig` 成功后） | `{ pluginId, key }`（不广播配置值） |
| `audio:ended` / `audio:timeUpdate` | 按需由声明了 `emits` 的插件广播 | 由发出方决定 |

`connectPluginHostEvents(pm)` 负责把宿主状态变化桥接到事件总线，只在 `pm.hasSubscribers(event)` 为真时才构造并广播负载。`audio:ended`、进度更新、缓冲、错误等低层高频事件不走状态广播，请使用 `AudioBridge` 的订阅回调。

## 9. 配置管理

`BasePlugin.getConfig / setConfig` 基于 `manifest.configSchema`：

```ts
configSchema: {
  enabled: { type: 'boolean', default: true, label: '启用' },
  autoResume: { type: 'boolean', default: true, label: '自动恢复' },
}
```

- `getConfig(key, defaultValue?)`：已存储且类型合法 → 存储值；否则依次回落 `configSchema[key].default` → 调用方传入的 `defaultValue`；
- `setConfig(key, value)`：声明的键会校验类型（`number` 需为有限数字、`boolean`、`string`）；不合法时返回 `false` 且不写入；未声明 schema 的键可自由存取；
- 数值项可声明 `min / max / step`，设置页据此渲染 `input[type=number]` 并在失焦 / 回车时 clamp 到区间；
- 配置实际存放在沙盒存储的 `config` 键下。

设置页配置联动（C3）：

- `pm.getAllPlugins()` 的摘要包含 `configSchema`（拷贝）与当前 `config`（已含默认值回落）；
- 设置页按 `configSchema` 渲染表单，调用 `pm.updatePluginConfig(pluginId, key, value)` 保存：内部调用插件 `setConfig` 校验类型，成功后通过 `onStateChange` 通知界面并广播 `plugin:configChanged` 事件（`{ pluginId, key }`）；
- UI 组件可经 `hooks/usePluginEvent(event, handler)` 以 `ui` 身份订阅插件事件总线，例如 `VisualizerBackground` 监听 `plugin:configChanged` 实时应用频谱参数（`VisualizerBackground` 同时按插件启用状态决定是否渲染）。

## 10. 沙盒与持久化

`this.sandbox` 提供：

- `storage`（`PluginStorage`）：按 `plugin:{id}.` 前缀隔离的 localStorage 封装，提供 `get<T>(key)` / `set(key, value)` / `remove(key)` / `keys()` / `clear()`；内部维护按前缀的键索引（见 `utils/pluginStorageIndex.ts`：首次 `keys()` / `clear()` 惰性扫描一次，之后由 `set` / `get` / `remove` 增量维护，`keys()` 时裁剪被外部删除的失效条目），避免每次 `keys()` 全量遍历 localStorage；绕过 `PluginStorage` 直接写 / 删 `plugin:*` 键的宿主代码（如数据治理回滚与清理）需分别调用 `syncPluginStorageKey(fullKey)` / `forgetPluginStorageKey(fullKey)` 登记，`clear()` 则会在卸载时做一次全前缀兜底扫描。`set` 收到 `undefined` / 函数 / `Symbol` 等不可 JSON 序列化的值时会跳过写入并清理该键（不会写入 `"undefined"` 损坏条目）；`remove` / `keys` / `clear` 与 `get` / `set` 一样捕获 localStorage 异常，不会把存储错误抛进插件生命周期；卸载时管理器还会无条件调用 `clear()` 兜底清理；
- `timers`（`TimerTracker`）：`setTimeout` / `setInterval` / `clearTimeout` / `clearInterval` / `destroyAll` / `count`，回调异常统一隔离（同步 `throw` 被 `try/catch` 捕获，回调返回 Promise 时的 rejection 也会被显式 catch 记录，不产生 unhandled rejection）；`disable` / 启用或加载失败 / 取消 / `uninstall` / `destroy` 时由管理器统一回收全部定时器并关闭追踪（`close()`，期间新的调度被忽略，迟到的超时钩子无法重新注册定时器），再次 `load` / `enable` 时重新打开（`open()`）；卸载 / 销毁后沙盒整体关闭（`sandbox.close()`），存储写入与读取一并拒绝；
- `createElement(tag, content?, url?)`：仅允许静态展示标签白名单（`div / span / p / h1–h6 / section / article / header / footer / main / aside / nav / figure / figcaption / blockquote / pre / code / strong / em / small / br / hr / img / a / button / label / time / progress / canvas / ul / ol / li / table / thead / tbody / tr / th / td`），`script / iframe / object / embed / link / style / form / svg / template / audio / video` 等会抛错；文本统一通过 `textContent` 写入。
  - `a`：强制 `rel="noopener noreferrer"` 与 `target="_blank"`；`url` 可传第三参，只允许 `http/https/mailto` 或同源相对路径，`javascript: / data: / file: / vbscript: / //host` 抛错；
  - `img`：强制 `referrerpolicy="no-referrer"` 与 `loading="lazy"`；`url` 仅允许 `http/https` 或同源相对路径，`data: / file: / blob: / javascript:` 抛错；校验函数 `isSafeElementUrl(url, 'link' | 'image')` 可单独复用与测试；
  - URL 守卫拒绝控制字符与反斜杠（控制字符与 `\`）：浏览器解析时会剥离制表 / 换行并归一化反斜杠，`/\evil.com`、`/\t/evil.com` 这类伪装成相对路径的地址会被解析为协议相对外链，因此一律拒绝；相对路径仅允许单斜杠 `/`（非 `//`）、`./`、`../` 开头，合法地址经 `trim()` 后写入属性。
  - 再次强调：这些限制属于误用防护，不能拦截插件绕过 `sandbox` 直接操作 DOM 属性。

### 10.1 插件配置 / 数据导出导入

设置 → 插件提供「导出插件数据 / 导入插件数据」入口（`plugins/pluginDataTransfer.ts`，宿主胶水层）：

- **导出**：遍历当前已注册插件，打包各自 `sandbox.storage` 中的 `config` 键（单独放入 `config`）与其他存储键，格式为 `{ format: 'qy-plugin-data', version: 1, exportedAt, plugins: [{ id, name?, version?, config, storage }] }`；仅数据，不包含可执行代码。桌面端经 IPC `plugin:export-data` 弹保存对话框落盘；
- **导入校验**：先整包校验——`format` / `version` 必须匹配，插件 `id` 须符合 manifest 规则且不可重复，`config` / `storage` 必须为 JSON 对象，拒绝 `__proto__` / `constructor` / `prototype` 保留键与超深嵌套（`storage` 不得包含保留键 `config`）；任一问题整包拒绝，不写入任何数据；
- **导入合并**：仅写入本机已注册插件（未安装 / 已移除的跳过并计入 `skippedPlugins`）；同名键以导入值为准，本地独有键保留；配置键经 `updatePluginConfig` 按 `configSchema` 校验类型、数值按 `min/max` clamp，并广播 `plugin:configChanged` 驱动界面实时更新；类型不符的配置键被拒并计入 `rejectedConfigKeys`；
- **内存同步**：核心统计键 `plugin:stats.stats` 写入后调用 `reloadPlayStatsFromStorage()` 同步核心服务内存态；其他插件的存储类数据由插件自行读取，内存态一般在下次加载 / 重启后生效；
- **与全量备份的关系**：全量数据备份（`services/DataBackup`）不包含插件数据（`plugin:*`）与插件启停 / 移除状态（`plugin_manager_state`），插件数据请通过本入口单独导出导入。

## 11. 插件 UI 接入方式

插件实现保持纯 TS（不写 JSX），React 侧通过 `PluginManager.getInstance().getPlugin<T>(id)` 读取插件公开 API。例如频谱背景：

```ts
const plugin = PluginManager.getInstance().getPlugin<SpectrumBackgroundPlugin>('spectrum-background')
const config = plugin?.getBackgroundConfig() ?? fallback
```

设置页插件区块（`PluginSettingsPanel`，由 `SettingsView` 挂载）通过 `pm.getAllPlugins()` 展示名称、版本、描述、权限说明、启用开关、错误原因与重试入口，并通过 `pm.onStateChange` 实时刷新；同时展示插件健康汇总（共 N 个 · 已启用 / 未启用 / 异常）、`configSchema` 参数表单、非核心插件的「移除（二次确认）」、已移除内置插件的「重新安装」入口，以及「导出插件数据 / 导入插件数据」入口。

UI 订阅插件变化的两条通道：

- 状态 / 配置变化：`pm.onStateChange(listener)`（启用、禁用、配置保存均触发）；
- 事件总线：`hooks/usePluginEvent(event, handler)` 以 `ui` 身份订阅 `SystemEvent`（如 `plugin:configChanged`），卸载时自动退订。

核心播放统计的界面实时性：`hooks/usePlayStatsVersion()` 使用 `useSyncExternalStore` 订阅 `services/playStats` 的版本号；播放页统计卡、个人中心、艺人中心、歌曲详情在播放结束 / 重置 / 治理清理后自动刷新，无需父组件重渲染触发。

## 12. 测试

- 既有聚合用例：`tests/unit/plugins.test.ts`（管理器、清单、续播、统计、AudioBridge）；
- 机制补齐用例：`tests/unit/pluginMechanism.test.ts`（状态同步、依赖与兼容性门禁、生命周期取消、事件来源校验、权限上下文、配置 Schema、卸载/安装、沙箱资源回收（停用 / 失败 / 取消时回收定时器与事件、音频桥订阅，卸载强制清理存储）、宿主事件桥）；
- 核心统计与 UI 联动：`tests/unit/playStats.test.ts`、`tests/unit/pluginUiIntegration.test.ts`（接线守护）、`tests/unit/pluginSettingsPanel.test.ts`（真实 DOM 交互：配置提交 / clamp、启停、移除二次确认、重新安装、插件数据导出 / 导入）与 `tests/unit/pluginUiHooks.test.ts`（真实 DOM：`usePluginEvent` 订阅 / 退订、`usePlayStatsVersion` 重渲染）；
- 插件数据导出导入：`tests/unit/pluginDataTransfer.test.ts`（导出打包、合并语义、未安装跳过、非法包 / 原型污染拒绝、统计内存同步）与 `tests/unit/ipcMainHandlers.test.ts`（`plugin:export-data` 保存对话框与载荷校验）；
- 沙盒标签 / URL / 存储索引与容错：`tests/unit/p3FontAndSandbox.test.ts`（标签与协议白名单、反斜杠 / 控制字符 URL 守卫、定时器同步与异步异常隔离、存储损坏值与 localStorage 异常容错、键索引）。

编写新插件测试的最小骨架：

```ts
import { PluginManager } from '@/plugins/PluginManager'
import { BasePlugin } from '@/plugins/PluginBase'

// 每个用例前重置单例与持久化白名单
localStorage.removeItem('plugin_manager_state')
PluginManager['reset']()
const pm = PluginManager.getInstance()
pm.register(new MyPlugin())
await pm.enable('my-plugin')
expect(pm.isEnabled('my-plugin')).toBe(true)
```

运行方式：`pnpm test`（或 `npx vitest run tests/unit/pluginMechanism.test.ts`）。

## 13. 现有内置插件

| 插件 | 版本 | 权限 | 定位与注意事项 |
|---|---|---|---|
| `stats` 播放统计 | 3.0.0 | 无 | **核心插件（`core: true`，不可停用）**。计数与持久化已收回核心服务 [`services/playStats`](../architecture.md)，插件只做展示 / 扩展委托；艺人中心、歌曲详情、播放统计面板、智能歌单「最近播放」、日记成长迁移都读核心服务，不再受插件开关影响 |
| `resume` 断点续播 | 2.0.0 | `read:audio` / `control:audio` | 每秒采样进度、按 10s 差值节流落盘；「记住最后播放位置」用户开关与权限校验由宿主注入的 `resumeFromPosition` 统一把关 |
| `spectrum-background` 频谱背景 | 2.2.0 | 无 | 只封装效果参数（opacity 0.1–0.9 / barCount 16–160，可在设置页调整）；不订阅音频、不广播事件；渲染入口 `VisualizerBackground` 会同时校验 `settings.spectrumBackgroundEnabled` 与插件启用状态，并订阅 `plugin:configChanged` 实时应用参数 |

判定标准：**数据被宿主核心模块依赖 → 收回核心并标 `core`；只影响单一体验且失败可降级 → 保持可停用插件。** 因此“要不要插件化”先看依赖方向，而不是先看功能新鲜度。

## 14. 开发者检查清单

- [ ] `manifest` 必填字段完整，`id` 符合小写连字符规范，`version` 为 semver；
- [ ] 只声明实际使用的权限；未声明 `read:audio` 就拿不到音频数据；
- [ ] 在 `onEnable` 中记录的订阅 / 定时器在 `onDisable` 中释放（沙盒定时器由 cleanup 兜底，事件订阅仍需手动 `off` 或依赖卸载清理）；
- [ ] 不在插件实现中直接 import `stores/`、`services/`、`hooks/` 等核心模块；需要新能力时扩展 `PluginAppContext` 与上下文工厂。`pluginMechanism.test.ts` 会静态扫描 `plugins/` 下所有非宿主胶水文件（`StatsPlugin.ts` 仅允许其核心依赖 `@/services/playStats`）；
- [ ] 明确沙盒不是安全边界：不要依赖 `sandbox` 阻断恶意代码，只注册经过审查的可信插件；
- [ ] 不修改 `AudioBridge` 返回的快照（已冻结，写入会抛错）；不假设 `getSnapshot()` 在 `onEnded` 内拿到的是刚结束的歌；
- [ ] 配置项通过 `configSchema` 声明类型与默认值；确需向其他插件广播事件时在 `manifest.emits` 显式声明；配置与沙盒存储中的值保持 JSON 可序列化（导出 / 导入会校验，不要存函数或类实例）；
- [ ] 使用 `sandbox.createElement` 创建 `a` / `img` 时传入安全 URL（禁止 `javascript:` / `data:` / `file:` / `blob:`）；
- [ ] 生命周期钩子保持短小，避免超过 3 秒超时；
- [ ] 为新增行为补充单元测试（状态、权限、事件或配置）。

## 15. 排查

- 设置 → 插件列表会显示 `ERROR` 原因与「重试」按钮；
- `pm.getHealth()` 返回插件总数、启用数、错误数与摘要列表；
- `pm.checkAllCompatibility()` 返回全部不兼容插件及原因（不修改状态）；
- `plugin.getSnapshot()` 可查看 `status / error / apiVersion / permissions / hasAppContext / timerCount`（调试与单测用）；
- 日志前缀分别为 `[PluginManager]`、`[PluginBase]`、`[PluginContext]`、`[PluginSandbox]`，便于过滤。
