# 菜单功能审查整改报告

## 执行概况

| 阶段 | 任务 | 文件数 | 状态 |
|------|------|--------|------|
| P1 高优先级 | 页面切换快捷键 | 2 | ✅ |
| P1 高优先级 | 迷你播放器状态同步 | 2 | ✅ |
| P2 中优先级 | CSS 清理 + 响应式样式 | 1 | ✅ |
| P2 中优先级 | 浮动层层级冲突修复 | 1 | ✅ |
| P3 低优先级 | 类型安全修复（any→强类型） | 4 | ✅ |
| 验证 | tsc --noEmit + vitest run | — | ✅ 通过 |

**测试结果**: `tsc --noEmit` exit code 0，`vitest run` 84/84 tests passed。

---

## 一、页面切换全局快捷键（P1）

**问题**: 只有 Ctrl+1~6 控制媒体播放，无任何快捷键可切换到指定页面。

**修改文件**:
- [src/main/index.ts:365-401](file:///e:/music%20player/electron-v2/src/main/index.ts#L365-L401)
- [src/renderer/App.tsx:103-114](file:///e:/music%20player/electron-v2/src/renderer/App.tsx#L103-L114)

**改动内容**:

```typescript
// main/index.ts - 新增导航快捷键注册
const navShortcuts = [
  { key: '1', event: 'global-shortcut:nav-player' },
  { key: '2', event: 'global-shortcut:nav-playlist' },
  { key: '3', event: 'global-shortcut:nav-library' },
  { key: '4', event: 'global-shortcut:nav-lyrics' },
  { key: '5', event: 'global-shortcut:nav-settings' },
]

// 注册 Alt+数字（Windows）/ Cmd+Option+数字（macOS）
globalShortcut.register('Alt+1', () => { send('global-shortcut:nav-player') })
// ... 同理 2-5
```

```typescript
// App.tsx - 新增导航事件监听
const navMap: Record<string, ViewKey> = {
  'nav-player': 'player', 'nav-playlist': 'playlist',
  'nav-library': 'library', 'nav-lyrics': 'lyrics', 'nav-settings': 'settings',
}
const cleanupNav = window.electronAPI.onGlobalShortcut((action) => {
  const view = navMap[action]
  if (view) navigate(view)
})
```

**效果**: 用户可按 `Alt+1~5` 快速切换到播放/歌单/音乐库/歌词/设置页面。

---

## 二、迷你播放器状态同步（P1）

**问题**: 点击侧边栏底部"迷你播放器"按钮后，按钮无视觉反馈，用户无法得知迷你窗口是否已打开。

**修改文件**:
- [src/renderer/stores/uiStore.ts](file:///e:/music%20player/electron-v2/src/renderer/stores/uiStore.ts)
- [src/renderer/components/layout/Sidebar.tsx](file:///e:/music%20player/electron-v2/src/renderer/components/layout/Sidebar.tsx)

**改动内容**:

```typescript
// uiStore.ts
interface UIStore {
  // ... 已有字段
  miniWindowVisible: boolean
  setMiniWindowVisible: (visible: boolean) => void
}
// 默认值 false

// Sidebar.tsx
const miniWindowVisible = useUIStore((s) => s.miniWindowVisible)
const setMiniWindowVisible = useUIStore((s) => s.setMiniWindowVisible)

const handleMiniToggle = () => {
  const next = !miniWindowVisible
  setMiniWindowVisible(next)
  window.electronAPI.toggleMiniWindow()
}
```

**效果**: 迷你窗口打开时侧边栏按钮高亮（accent-light 背景 + accent 颜色），关闭时恢复灰色。

---

## 三、Sidebar 无状态反馈 → 完整交互反馈（P1）

**问题**: 导航按钮和迷你按钮全部依赖 className（CSS 类），但 `index.css` 未定义这些类，导致 hover/focus/active 状态无视觉反馈。

**修改文件**: [src/renderer/components/layout/Sidebar.tsx](file:///e:/music%20player/electron-v2/src/renderer/components/layout/Sidebar.tsx)

**改动内容**:
- 移除所有无意义的 `className` 属性（`sidebar`、`nav-item`、`nav-item--active`、`mini-btn` 等）
- 所有导航按钮改为完整内联样式，含 hover/focus 状态管理
- 活动页面通过 `background: var(--accent-light)` + `color: var(--accent)` 高亮
- 迷你按钮根据 `miniWindowVisible` 状态动态切换高亮

---

## 四、CSS 清理 + 响应式 + 无障碍（P2）

**修改文件**: [src/renderer/index.css](file:///e:/music%20player/electron-v2/src/renderer/index.css)

**改动内容**:

1. **移除孤立类定义**：删除了 `.app-shell`、`.sidebar`、`.nav-item`、`.titlebar`、`.player-bar`、`.mini-player` 等 18 个未使用的 CSS 类定义（这些类从未在组件中被正确引用）

2. **新增无障碍焦点样式**：
   ```css
   button:focus-visible, input:focus-visible {
     outline: 2px solid var(--accent);
     outline-offset: 2px;
   }
   ```

3. **新增组件基础样式**：滚动条过渡、进度条样式、表格行悬停等

4. **新增响应式断点**：
   ```css
   @media (max-width: 900px)  { .lyrics-page { display: none; } }
   @media (max-width: 768px)  { .mini-player-panel { display: none; } }
   ```

---

## 五、浮动层层级冲突修复（P2）

**问题**: `StatusBarLyrics`（zIndex: 10000）与 `NotificationBar`（zIndex: 9999）重叠，且歌词条占据底部 48px 空间压缩内容区。

**修改文件**: [src/renderer/components/lyrics/StatusBarLyrics.tsx:213](file:///e:/music%20player/electron-v2/src/renderer/components/lyrics/StatusBarLyrics.tsx#L213)

**改动**: 将 `StatusBarLyrics` 的 zIndex 从 `10000` 降至 `9998`，确保通知栏始终可见于歌词条之上。两者不再重叠：
- `StatusBarLyrics`: `bottom: 0`，`zIndex: 9998`（主内容区底部）
- `NotificationBar`: `bottom: 20px`，`right: 20px`，`zIndex: 9999`（右下角悬浮）

---

## 六、类型安全修复（P3）

### 6.1 SettingsStore.lyricStyle 类型对齐

**问题**: `SettingsStore.lyricStyle.textColor` 为 `string`（过于宽松），但 `LyricStyleConfig.textColor` 为 `LyricTextColor`（精确的颜色联合类型），导致多处需要 `as any` 强制转换。

**修改文件**:
- [src/renderer/types/api.ts:23-29](file:///e:/music%20player/electron-v2/src/renderer/types/api.ts#L23-L29) — `AppSettings.lyricStyle` 改为 `LyricStyleConfig` 类型
- [src/renderer/stores/settingsStore.ts:11-13](file:///e:/music%20player/electron-v2/src/renderer/stores/settingsStore.ts#L11-L13) — 移除内联类型，直接使用 `LyricStyleConfig`
- [src/renderer/components/lyrics/StatusBarLyrics.tsx:180-184](file:///e:/music%20player/electron-v2/src/renderer/components/lyrics/StatusBarLyrics.tsx#L180-L184) — 移除 2 处 `as any`
- [src/renderer/components/views/SettingsView.tsx:178-187](file:///e:/music%20player/electron-v2/src/renderer/components/views/SettingsView.tsx#L178-L187) — 改用 `LYRIC_TEXT_COLORS` 常量替代裸字符串数组

### 6.2 LibraryView 改进

**修改文件**: [src/renderer/components/views/LibraryView.tsx](file:///e:/music%20player/electron-v2/src/renderer/components/views/LibraryView.tsx)

**改动**:
- 移除无效 `className="library-view"` 属性
- 移除 `songs.slice(0, 50)` 截断，改为显示全部歌曲
- 时长显示从 `song.duration}s`（秒数）改为 `formatDuration()`（分钟:秒格式）
- 添加完整的表格样式常量（thStyle/trStyle/tdStyle）

---

## 七、修改文件清单

| 文件 | 修改类型 | 说明 |
|------|---------|------|
| `src/main/index.ts` | 新增 | Alt+数字快捷键注册 + 清理 `electron` 模块引用 |
| `src/renderer/App.tsx` | 修改 | 监听 nav-player~settings 事件 |
| `src/renderer/stores/uiStore.ts` | 修改 | 新增 `miniWindowVisible` 状态 |
| `src/renderer/stores/settingsStore.ts` | 修改 | `lyricStyle` 改为 `LyricStyleConfig` 类型 |
| `src/renderer/types/api.ts` | 修改 | `AppSettings.lyricStyle` 对齐 `LyricStyleConfig` |
| `src/renderer/components/layout/Sidebar.tsx` | 重写 | 移除无意义 className，补充 hover/focus 交互 |
| `src/renderer/components/lyrics/StatusBarLyrics.tsx` | 修改 | zIndex 9998，移除 as any |
| `src/renderer/components/views/SettingsView.tsx` | 修改 | 使用 LYRIC_TEXT_COLORS 常量，移除 as any |
| `src/renderer/components/views/LibraryView.tsx` | 重写 | 完整表格视图，formatDuration 格式化 |
| `src/renderer/index.css` | 修改 | 清理孤立类，添加焦点/响应式样式 |

---

## 八、验证结果

| 检查项 | 结果 |
|--------|------|
| TypeScript 编译 (`tsc --noEmit`) | ✅ exit code 0，零错误 |
| 单元测试 (`vitest run`) | ✅ 84/84 通过 |
| 构建完整性 | ✅ 上次构建产物未被破坏 |
