# 动态背景功能说明与配置文档

播放时自动将当前歌曲封面切换为应用动态背景，含模糊处理、渐变叠加与交叉淡入过渡。本文档覆盖实现原理、配置参数、部署步骤与 Navidrome 适配预留点。

## 1. 功能概览

| 项 | 说明 |
| --- | --- |
| 触发时机 | 当前播放歌曲变化（`audioStore.currentSong` 变更）时自动切换 |
| 视觉效果 | 封面铺满窗口 → 高斯模糊 → 暗化/饱和 → 渐变叠加融入底色 |
| 切换动画 | 双层交叉淡入（新层淡入 800ms，旧层淡出后销毁） |
| 预加载 | 切歌瞬间预载队列下一首封面，切换无白屏 |
| 默认状态 | 开启（设置 → 外观 → 动态背景，可随时关闭） |
| 无障碍 | 系统开启「减少动态效果」时自动禁用淡入动画 |

## 2. 实现架构

### 2.1 模块组成

```
┌─────────────────────────────────────────────┐
│ Shell.tsx（app-shell，position: relative）   │
│  ├─ DynamicBackground (z-index: 0, 绝对定位) │
│  │   ├─ 旧封面层（淡出中）                    │
│  │   ├─ 新封面层（淡入，blur + scale）        │
│  │   └─ 渐变叠加层（融入 --bg-primary）       │
│  ├─ Titlebar  (z-index: 1)                   │
│  └─ app-body  (z-index: 1, 背景透明)         │
└─────────────────────────────────────────────┘
```

| 文件 | 职责 |
| --- | --- |
| [DynamicBackground.tsx](../src/renderer/components/DynamicBackground.tsx) | 双层交叉淡入容器，订阅当前歌曲与开关，触发预加载 |
| [coverUrl.ts](../src/renderer/utils/coverUrl.ts) | 封面 URL 解析（本地路径 → `local-media://`，远程 URL 透传）与 `Image` 预加载 |
| [index.css](../src/renderer/index.css) | `dyn-bg-fade-in` 关键帧动画 + `prefers-reduced-motion` 降级 |
| [Shell.tsx](../src/renderer/components/layout/Shell.tsx) | 挂载背景层；开启时 app-body 背景透明使背景透显 |
| [Titlebar.tsx](../src/renderer/components/layout/Titlebar.tsx) | 抬升 z-index 至背景层之上，保拖拽区可交互 |
| [settingsStore.ts](../src/renderer/stores/settingsStore.ts) | `dynamicBackgroundEnabled` 持久化开关（默认 `true`） |

### 2.2 歌曲切换钩子

背景切换不新增事件源，直接复用播放核心状态：

- `useAudioStore((s) => s.currentSong)` — 播放/切歌/队列跳转统一经由此字段更新，组件响应式重渲染即完成切换；
- `useEffect(..., [currentSong?.id])` 内调用 `useQueueStore.getState().peekNext()` 取下一首并 `preloadCover()` 预载其封面。

### 2.3 封面获取与预加载

`resolveCoverUrl(cover)` 解析优先级：

1. 空值 → `null`（隐藏背景层，回退原纯色背景）；
2. 已是可加载 URL（`http(s)://`、`blob:`、`data:`、`local-media:`）→ 原样透传；
3. 本地文件路径（含 Windows 反斜杠路径）→ `toMediaUrl()` 编码为 `local-media://` 协议 URL（主进程 `media-protocol.ts` 提供流式读取）。

预加载使用浏览器原生 `new Image()` 触发解码缓存，无额外内存占用；预载失败静默忽略（封面可选，不阻塞播放）。

### 2.4 渲染参数

封面层（CoverLayer）样式：

```css
background-size: cover;          /* 任意分辨率铺满，裁切保比例 */
background-position: center;
filter: blur(40px) brightness(0.55) saturate(1.2);
transform: scale(1.15);          /* 放大补偿模糊边缘透明 */
```

渐变叠加层：

```css
background: linear-gradient(180deg,
  rgba(0,0,0,0.15) 0%, transparent 30%, var(--bg-primary) 96%);
```

动画（index.css）：

```css
@keyframes dyn-bg-fade-in { from { opacity: 0; } to { opacity: 1; } }
.dyn-bg-layer-enter { animation: dyn-bg-fade-in 0.8s ease both; }
@media (prefers-reduced-motion: reduce) { .dyn-bg-layer-enter { animation: none; } }
```

### 2.5 分辨率自适应

- 背景层 `position: absolute; inset: 0` 跟随窗口尺寸；
- `background-size: cover` 保证任意宽高比下铺满不变形；
- 模糊+放大组合使低分辨率封面放大后仍自然；
- 无需按断点适配，窗口缩放实时生效。

## 3. 配置选项

### 3.1 设置面板（设置 → 外观）

| 配置项 | 类型 | 范围 / 取值 | 默认 | 说明 |
| --- | --- | --- | --- | --- |
| `dynamicBackgroundEnabled` | 开关 | — | `true` | 总开关；关闭后立即回退原纯色背景 |
| `dynBgEffect` | 效果模式 | `blur` / `clear` / `gradient` | `blur` | 见下方效果模式说明 |
| `dynBgBlur` | 滑条 | 0–60 px，步进 2 | `40` | 高斯模糊半径；`clear` 模式下不参与 |
| `dynBgBrightness` | 滑条 | 0.30–1.20，步进 0.05 | `0.55` | 背景亮度；暗色主题配合 0.3–0.6，亮色主题配合 0.8–1.2 |
| `dynBgTransitionMs` | 滑条 | 400–1500 ms，步进 100 | `800` | 双层交叉淡入时长，与 CSS 动画同步 |
| `dynBgPulse` | 开关 | — | `false` | 音频律动（低频驱动封面呼吸缩放） |

> 模糊量 + 亮度同时为默认值时，App.tsx 移除 `--dyn-bg-filter` 覆写，自动回落主题感知令牌（暗 `blur(40px) brightness(0.55)` / 亮 `blur(44px) brightness(1.06)`）。

### 3.2 效果模式

| 模式 | 滤镜公式 | 说明 |
| --- | --- | --- |
| `blur` | `blur(${dynBgBlur}px) brightness(${dynBgBrightness}) saturate(1.2)` | 经典毛玻璃效果（默认） |
| `clear` | `brightness(${dynBgBrightness}) saturate(1.05)` | 清晰压暗，无模糊，适合高分辨率封面 |
| `gradient` | `blur(${dynBgBlur}px) brightness(${dynBgBrightness}) saturate(1.4)` + accent 径向叠加 | 模糊 + accent 色径向光晕混合，适合 accent 色彩丰富的封面 |

**主题感知回落**：`blur` 模式下若用户未手动覆写参数（blur=40 且 brightness=0.55），滤镜使用 `var(--dyn-bg-filter)` CSS 令牌，明暗主题自动适配。

### 3.3 音频律动（`dynBgPulse`）

原理：[useAudioPulse](../src/renderer/hooks/useAudioPulse.ts) 每帧从 `AnalyserNode` 提取低频（20–200 Hz）能量，归一化到 `0–1` 后写入容器 CSS 变量 `--pulse`。封面层 `transform: scale(calc(1.15 + var(--pulse, 0) * 0.05))` 仅做 transform 合成，零 CPU 重排。

- 律动仅在 `dynBgPulse = true` 且 `isPlaying = true` 且存在封面时激活
- 空闲（暂停 / 无声）时 `--pulse` 归 0，封面回到静止放大
- `prefers-reduced-motion` 时自动禁用律动（hook 内 `matchMedia` 监听）

## 4. 部署步骤

该功能为应用内建，无需独立部署：

1. 正常构建应用：`pnpm build`（渲染层 + 主进程 + preload 三段构建均已验证通过）；
2. 启动后默认开启，播放任意带封面的歌曲即生效；
3. 旧版本用户升级后，zustand persist 浅合并会自动补齐默认值（开启），无需数据迁移。

可调常量（代码内，[DynamicBackground.tsx](../src/renderer/components/DynamicBackground.tsx)）：

| 常量 | 默认 | 说明 |
| --- | --- | --- |
| `TRANSITION_MS` | `800` | 交叉淡入时长（毫秒），与 CSS 动画 `0.8s` 保持一致 |
| `scale` | `1.15` | 封面放大系数，须随 blur 增大而增大 |

> 修改 `TRANSITION_MS` 时需同步修改 index.css 中动画时长，二者必须一致。

验证命令：

```bash
npx tsc --noEmit   # 类型检查
npx vitest run     # 单元/集成测试（含 coverUrl 7 例、settingsStore 开关用例）
npx vite build     # 生产构建
```

## 5. Navidrome 适配预留点

当前版本尚未接入 Navidrome 音源，但背景功能已按远程封面就绪设计，接入时**无需改动背景组件**：

| 预留点 | 位置 | 说明 |
| --- | --- | --- |
| 远程封面透传 | [coverUrl.ts](../src/renderer/utils/coverUrl.ts) `READY_URL_RE` | Navidrome `getCoverArt` 返回的 `http(s)://` URL 直接透传加载，如 `http://nas.local:4533/rest/getCoverArt?id=xxx&u=xxx` |
| 远程音频播放 | [AudioService.ts](../src/renderer/services/AudioService.ts) `isRemote` | 已支持 http(s) 音频流，与封面共用同一套远程判定思路 |
| 预加载 | `preloadCover()` | 对远程封面同样有效，浏览器 HTTP 缓存天然去重 |

接入 Navidrome 音源层时只需保证 `Song.cover` 字段填入封面 URL（推荐带认证参数的完整 getCoverArt 地址），动态背景、列表封面、播放器封面即全链路生效。

**NAS 部署注意事项（预留）**：

- 封面请求建议附带 `v`（版本）与 `c`（客户端）参数以命中 Navidrome 缓存；
- 大尺寸封面可经 `size` 参数降采样（如 `size=600`），背景场景无需原图；
- 跨域场景下 `<img>`/CSS 背景不受 CORS 限制，可直接加载。

## 6. 边界行为

| 场景 | 行为 |
| --- | --- |
| 歌曲无封面 | 背景层隐藏，保持原纯色背景 |
| 封面加载失败 | 保持上一张背景直至下一次成功切换 |
| 停止播放（currentSong 为 null） | 背景层隐藏 |
| 快速连续切歌 | 定时器清理旧层，仅最新两层参与过渡，无堆积 |
| 系统减少动态效果 | 动画禁用，瞬时切换 |
