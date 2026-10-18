# 音乐库整改最终回归报告

> 基线：《音乐库系统性审查与合规审核报告》
> 范围：P0 / P1 / P2 全部批次 + 魔数嗅探重构 + 歌曲去重 + 二次回归（2026-10-13）
> 验证（2026-10-13 更新）：type-check 0 error · vitest 310/310 passed (23 files) · lint 0 errors (9 warnings 均为预先存在) · pnpm audit 1 moderate（仅 dev 传递依赖）
> 运行时：Electron 44.7.0 · Vite 6.4.4 · TypeScript 5.9.3 · Node.js 24.15.0（dev）

---

## 一、批次总览

| 批次 | 优先级 | 修复项 | 涉及文件 | 状态 |
|------|--------|--------|----------|------|
| P0 核心失效 | P0 | S1 / S2 / H1 / H2 / P3 | `AudioService.ts` · `StatsPlugin.ts` · `Id3Parser.ts` · `MusicLibrary.ts` | ✅ |
| P1 质量修复 | P1 | M1 / M2 / M3 / M4 / M5 / P1 | `manifest.ts` · `Id3Parser.ts` · `MusicLibrary.ts` · `libraryStore.ts` · `probeDurations` | ✅ |
| P2 风险项 | P2 | C1 / C2 / C3 | `base.ts` · `Id3Parser.ts` · `ipc.ts` · `preload/index.ts` · `api.ts` · `SettingsView.tsx` | ✅ |
| 统计口径 | P2 | M7 / M8 | `StatsPlugin.ts` | ✅ |
| 质量优化 | P2 | B1–B7 | `StatsPlugin.ts` · `MusicLibrary.ts` · `inferLyricPath.ts` · `Id3Parser.ts` | ✅ |
| 格式解析 | P2 | M4A / OGG / Opus 解析器 | `Id3Parser.ts` | ✅ |
| 魔数嗅探 | P2 | `parseAudioHeader` 魔数优先分发 | `Id3Parser.ts` | ✅ |
| 歌曲去重 | P2 | 双维度去重（名称 + 时长） | `MusicLibrary.ts` · `libraryStore.ts` | ✅ |

---

## 二、P0 批次明细

### S1 — 连播统计错位

- **根因**：`AudioService` 的 `ended` 事件不携带"刚结束的歌"参数，`StatsPlugin._onSongEnded` 读到的是 `store.currentSong`（此时已被 `playNext()` 切换为下一首）
- **修复**：`AudioService` 在 `ended` 事件回调中传入"结束时的歌曲引用"；`StatsPlugin._onSongEnded(song)` 使用传入参数而非 `store.currentSong`
- **文件**：[AudioService.ts](file:///e:/music%20player/electron-v2/src/renderer/services/AudioService.ts) · [StatsPlugin.ts](file:///e:/music%20player/electron-v2/src/renderer/plugins/StatsPlugin.ts)

### S2 — FLAC 块类型 0x7F 错用

- **根因**：FLAC STREAMINFO 块类型码应为 `0x04`（0x7F 是"已废弃/未定义"）
- **修复**：`Id3Parser.parseFlacVorbis` 块类型判断 `0x7F → 0x04`；同步修正 `id3Parser.test.ts` 构造数据
- **文件**：[Id3Parser.ts](file:///e:/music%20player/electron-v2/src/renderer/parsers/Id3Parser.ts) · [id3Parser.test.ts](file:///e:/music%20player/electron-v2/tests/unit/id3Parser.test.ts)

### H1 — mostPlayed 取"最近播放"

- **根因**：`mostPlayed` 计算逻辑用了"最近播放时间"而非"播放次数"
- **修复**：`songs.reduce((a,b) => b.count > a.count ? b : a)` 取最高播放次数
- **文件**：[StatsPlugin.ts](file:///e:/music%20player/electron-v2/src/renderer/plugins/StatsPlugin.ts)

### H2 — ID3 标签 >4KB 整包丢失

- **根因**：`enrichWithId3Tags` 首读仅 4KB，带封面的 MP3（封面 200KB+）首读读不到完整 ID3 标签
- **修复**：先读 10 字节解析 ID3 头中的 `tagSize`，再二次 IPC 读 `min(tagSize, 上限)`；上限提到 64KB
- **文件**：[MusicLibrary.ts](file:///e:/music%20player/electron-v2/src/renderer/services/MusicLibrary.ts)

### P3 — mock-music 5 个 WAV 伪装 .mp3

- **根因**：`mock-music/` 下 5 个 `.mp3` 实际是 RIFF/WAV 容器，扩展名伪装
- **修复**：v2 仓库已无 `mock-music/` 目录，移除完成
- **验证**：`parseAudioHeader` 魔数嗅探后，RIFF 魔数直接返回 `{}`（无标签），不再走错分支

---

## 三、P1 批次明细

### M1 — semver `>=` / `<` 误判

- **根因**：`satisfiesVersion` 中 `>=` 和 `<` 运算符处理逻辑有误
- **修复**：`manifest.ts` 中 semver 比较改为 true 比较语义
- **文件**：[manifest.ts](file:///e:/music%20player/electron-v2/src/renderer/plugins/manifest.ts)

### M2 — 无 BOM UTF-16 丢首字符

- **根因**：ID3v2.4 文本标签若为 UTF-16 且无 BOM，`decodeId3v2Text` 丢首字符
- **修复**：显式判断 BOM 存在性，无 BOM 时按 UTF-16LE 解码并补 1 个空字符前缀
- **文件**：[Id3Parser.ts](file:///e:/music%20player/electron-v2/src/renderer/parsers/Id3Parser.ts)

### M3 — searchSongs 大小写失效 + 全表扫描

- **根因**：`where('title').startsWith(q)` 大小写敏感，小写查询匹配不到大写标题；兜底走全表 `toArray()`
- **修复**：`Song` 增加 `searchKey` 字段（小写 title+artist+album 拼接），建索引；搜索走 `where('searchKey').startsWith(q.toLowerCase())`
- **文件**：[MusicLibrary.ts](file:///e:/music%20player/electron-v2/src/renderer/services/MusicLibrary.ts) · [base.ts](file:///e:/music%20player/electron-v2/src/renderer/types/base.ts)

### M4 — enrichDurations 逐条事务

- **根因**：`enrichDurations` 逐条调用 `updateSong`，10 万首需 10 万次 IndexedDB 事务
- **修复**：`MusicLibrary.updateDurations(map)` 单事务 `bulkPut` 批量写入
- **文件**：[MusicLibrary.ts](file:///e:/music%20player/electron-v2/src/renderer/services/MusicLibrary.ts) · [libraryStore.ts](file:///e:/music%20player/electron-v2/src/renderer/stores/libraryStore.ts)

### M5 — importFromScan 死代码

- **根因**：`importFromScan` 逐条 IndexedDB + 全表 `toArray()` + 覆盖用户编辑字段，逻辑有害且从未被调用
- **修复**：删除 `importFromScan` 方法
- **文件**：[MusicLibrary.ts](file:///e:/music%20player/electron-v2/src/renderer/services/MusicLibrary.ts)

### P1 — probeDurations 失败文件无黑名单

- **根因**：`probeDurations` 对失败文件无缓存，万级库需 40–80 分钟反复超时
- **修复**：加失败黑名单（`Set` 缓存）+ audio 元素池复用
- **文件**：[MusicLibrary.ts](file:///e:/music%20player/electron-v2/src/renderer/services/MusicLibrary.ts)

---

## 四、P2 批次明细

### C1 — 版权来源字段

- **修复**：`Song` 类型扩展 `copyright?: string`；ID3 `TCOP` / FLAC `COPYRIGHT` / OGG `COPYRIGHT` / MP4 `cprt` 通配映射；Dexie schema v3 加 `copyright` 字段
- **文件**：[base.ts](file:///e:/music%20player/electron-v2/src/renderer/types/base.ts) · [Id3Parser.ts](file:///e:/music%20player/electron-v2/src/renderer/parsers/Id3Parser.ts) · [MusicLibrary.ts](file:///e:/music%20player/electron-v2/src/renderer/services/MusicLibrary.ts)

### C2 — mock-music 清理

- **状态**：v2 仓库已无 `mock-music/` 目录，无需额外操作

### C3 — 授权确认 UI

- **修复**：`fs:open-directory` 不再自动 `authorizeDir`，仅返回目录；新增 `fs:authorize-directory` 显式授权通道；SettingsView 内联确认条（"将授权读取以下目录（重启后保持授权）" + 路径 + 确认/取消）
- **文件**：[ipc.ts](file:///e:/music%20player/electron-v2/src/main/ipc.ts) · [preload/index.ts](file:///e:/music%20player/electron-v2/src/preload/index.ts) · [api.ts](file:///e:/music%20player/electron-v2/src/renderer/types/api.ts) · [SettingsView.tsx](file:///e:/music%20player/electron-v2/src/renderer/components/views/SettingsView.tsx)

### M7 — duration 为 0 时 totalTime 偏低

- **修复**：`_onSongEnded` 中 `duration > 0` 才累加 `totalPlays` / `totalTime`，避免未 probe 的歌污染统计
- **文件**：[StatsPlugin.ts](file:///e:/music%20player/electron-v2/src/renderer/plugins/StatsPlugin.ts)

### M8 — getStats 浅拷贝外泄

- **修复**：`getStats()` 改深拷贝（嵌套数组/对象展开拷贝），调用方无法通过返回引用篡改内部状态
- **文件**：[StatsPlugin.ts](file:///e:/music%20player/electron-v2/src/renderer/plugins/StatsPlugin.ts)

---

## 五、质量优化明细（B1–B7）

### B1 — StatsPlugin songs/artists 改 Map

- **修复**：内部 `Array` → `Map`，`_onSongEnded` 查找 O(n)→O(1)；`onLoad` 时 Array→Map 反序列化；公开 API 仍返回 Array；截断逻辑改 Map 尾部删除（保留最早插入）
- **文件**：[StatsPlugin.ts](file:///e:/music%20player/electron-v2/src/renderer/plugins/StatsPlugin.ts)

### B2 — _save 节流

- **修复**：`_save` 500ms 节流（`_saveTimer` + `sandbox.timers.setTimeout`）；`onDisable` / `onUninstall` / `resetStats` 时 `_flushSave` 立即落盘
- **文件**：[StatsPlugin.ts](file:///e:/music%20player/electron-v2/src/renderer/plugins/StatsPlugin.ts)

### B3 — probeDurations 复用 audio 元素池

- **状态**：已在 P1 批次完成（失败黑名单 + audio 元素池）

### B4 — generateSafeId 改 64 位 FNV-1a

- **修复**：`generateSafeId` 用 BigInt 实现 64 位 FNV-1a（offset `0xcbf29ce484222325n`，prime `0x00000100000001b3n`），36 进制 13 位 + 路径长度后缀
- **文件**：[MusicLibrary.ts](file:///e:/music%20player/electron-v2/src/renderer/services/MusicLibrary.ts)

### B5 — inferLyricPath 变体匹配重构

- **修复**：`inferLyricPath` 用函数生成器列表（`variantGenerators: Array<(b) => string>`）；模块级 `AUDIO_EXT_RE` 常量；`slice` 替代动态正则
- **文件**：[inferLyricPath.ts](file:///e:/music%20player/electron-v2/src/renderer/utils/inferLyricPath.ts)

### B6 — ID3v2.4 增加 TDRC 映射

- **修复**：`TEXT_TAG_MAP` 加 `TDRC: 'year'`；year 解析用 `^(\d{4})` 提取前 4 位年份（兼容 ISO 时间戳）
- **文件**：[Id3Parser.ts](file:///e:/music%20player/electron-v2/src/renderer/parsers/Id3Parser.ts)

### B7 — 帧 ID 校验收紧

- **修复**：4 字节帧 ID 全为 ASCII 字母/数字（`0x30`–`0x5A`）才进入帧解析，避免无效帧污染
- **文件**：[Id3Parser.ts](file:///e:/music%20player/electron-v2/src/renderer/parsers/Id3Parser.ts)

---

## 六、格式解析明细（M4A / OGG / Opus）

### M4A / MP4 解析器

- **修复**：`moov → udta → meta → ilst → 子 atom` 四级查找；`MP4_TAG_MAP`（`\xa9nam`→title / `\xa9ART`→artist / `\xa9alb`→album / `\xa9gen`→genre / `\xa9day`→year / `cprt`→copyright）；`decodeMp4String` 自动识别 UTF-16BE / UTF-8
- **文件**：[Id3Parser.ts](file:///e:/music%20player/electron-v2/src/renderer/parsers/Id3Parser.ts)

### OGG / Opus 解析器

- **修复**：检查 `OggS` 魔数，扫描 `vorbis`（6 字节）或 `OpusTags`（8 字节）魔数定位评论头；复用 FLAC Vorbis Comment 键值对结构；`OGG_VORBIS_MAP`（TITLE/ARTIST/ALBUM/GENRE/DATE/COPYRIGHT）
- **文件**：[Id3Parser.ts](file:///e:/music%20player/electron-v2/src/renderer/parsers/Id3Parser.ts)

---

## 七、魔数嗅探重构

### parseAudioHeader 魔数优先分发

- **根因**：原 `parseAudioHeader` 按扩展名 switch 分发，伪装文件格式（如 RIFF/WAV 伪装 `.mp3`）走错分支
- **修复**：优先按文件头前 4 字节魔数分发，扩展名作为降级匹配

| 魔数 | 字节序列 | 分发到 | 说明 |
|------|---------|--------|------|
| `ID3` | `49 44 33` | `parseId3v2` | MP3/AAC 带 ID3 头 |
| `fLaC` | `66 4C 61 43` | `parseFlacVorbis` | FLAC Vorbis Comment |
| `ftyp` | `66 74 79 70`（第 5–8 字节） | `parseMp4Atom` | M4A/MP4 atom 结构 |
| `OggS` | `4F 67 67 53` | `parseOggComment` | OGG Vorbis/Opus |
| `RIFF` | `52 49 46 46` | `{}` | WAV 伪装 .mp3，无标签 |
| 不匹配 | — | 扩展名 switch | 降级到原有逻辑 |

- **文件**：[Id3Parser.ts](file:///e:/music%20player/electron-v2/src/renderer/parsers/Id3Parser.ts)

---

## 七-b、歌曲去重（双维度：名称 + 时长）

### 功能说明

在时长探测（`probeDurations`）完成后，对全库执行双维度去重：

| 匹配维度 | 规则 |
|---------|------|
| 歌曲名称 | 忽略大小写 + 首尾空白 |
| 时长 | 差值 ≤ `DURATION_TOLERANCE_SEC`（1 秒） |

**不要求艺术家相同**——同一歌曲由不同歌手翻唱（名称+时长一致）会被正确去重。

### 防御规则

- 双方 `duration === 0`（未探测到时长）→ 不判定为重复，保留两者
- 一方 `duration === 0`、另一方有效 → 不判定为重复
- 同名同时长不同版本（差值 > 1s）→ 不判定为重复

### 实现

| 函数 | 文件 | 说明 |
|------|------|------|
| `isDuplicateSong(a, b)` | [MusicLibrary.ts](file:///e:/music%20player/electron-v2/src/renderer/services/MusicLibrary.ts#L479-L487) | 纯函数，双维度匹配判断 |
| `deduplicateSongs(songs)` | [MusicLibrary.ts](file:///e:/music%20player/electron-v2/src/renderer/services/MusicLibrary.ts#L494-L507) | 纯函数，对数组执行 O(n²) 去重，保留每组首个 |
| `removeDuplicates()` | [MusicLibrary.ts](file:///e:/music%20player/electron-v2/src/renderer/services/MusicLibrary.ts#L383-L396) | 实例方法，加载全库 → 按 `addedAt` 排序 → 去重 → 单事务批量删除 |
| `enrichDurations` 集成 | [libraryStore.ts](file:///e:/music%20player/electron-v2/src/renderer/stores/libraryStore.ts#L113-L122) | duration 写回后自动调用 `removeDuplicates`，内存 Map 同步清理 |

### 回归验证

- 15 个去重测试用例（[musicLibrary.test.ts](file:///e:/music%20player/electron-v2/tests/unit/musicLibrary.test.ts#L491-L610)）覆盖：
  - `isDuplicateSong`：9 个场景（完全一致 / 名称不同 / 时长差 >1s / 时长差 ≤1s / 双方 duration=0 / 一方 duration=0 / 大小写空白 / 不同艺术家同名同时长）
  - `deduplicateSongs`：4 个场景（完全重复 / 同名不同时长 / 混合场景 / 双方 duration=0）
  - `removeDuplicates`：2 个实例方法场景（删除重复 / 无重复）
  - `DURATION_TOLERANCE_SEC` 常量校验

---

## 八、回归验证

### 8.1 类型检查

```
$ pnpm type-check
> qingyan-music-player@2.0.0-alpha type-check
> tsc --noEmit
(exit code 0)
```

**结果：0 error**（2026-10-13 复核）

### 8.2 单元测试

```
$ pnpm test
> vitest run

 Test Files  23 passed (23)
      Tests  310 passed (310)
   Duration  ~15.6s
```

**结果：23 files / 310 tests，全部通过**（2026-10-13 复核）

| 测试文件 | 用例数 | 覆盖范围 |
|---------|--------|---------|
| `ipcMainHandlers.test.ts` | 39 | **二次回归新增**：main 进程全部 IPC 通道（窗口/迷你窗/fs/歌词/托盘/广播白名单/路径授权） |
| `musicLibrary.test.ts` | 45 | P0/P1/M3/C1 入库/搜索/批量 + 双维度去重 |
| `queueStore.test.ts` | 31 | 播放队列 |
| `libraryStore.test.ts` | 31 | P1/M4 持久化 |
| `refreshFix.e2e.test.ts`（integration） | 23 | 刷新修复集成回归 |
| `lyricSyncEngine.test.ts` | 22 | 歌词同步 |
| `playlistService.test.ts` | 17 | 播放列表 |
| `id3Parser.test.ts` | 14 | P0/S2 + M2/M6 + B6/B7 + M4A/OGG + 魔数嗅探 |
| `pluginManager.test.ts` | 13 | 插件生命周期 |
| `openFiles.test.ts` | 8 | 文件打开 |
| `libraryViewVirtual.test.ts` | 7 | 虚拟滚动 |
| `pluginManifest.test.ts` | 8 | P1/M1 semver |
| `settingsStore.test.ts` | 9 | 设置持久化 |
| `audioService.test.ts` | 9 | P0/S1 AudioService + crossfade/setBand 边界 |
| `lyricParser.test.ts` | 5 | 歌词解析 |
| `libraryPlay.test.ts` | 5 | P0/S1 播放流转 |
| `resumePlugin.test.ts` | 5 | 断点续播 |
| `inferLyricPath.test.ts` | 4 | B5 歌词路径推断 |
| `ipcFileDialogAuth.test.ts` | 3 | C3 授权确认 UI |
| `statsPlugin.test.ts` | 3 | P0/S1 + M7/M8 + B1/B2 |
| `helpers.test.ts` | 6 | 工具函数 |
| `preload-api-consistency.test.ts` | 1 | C3 preload 一致性 |
| `audioStore.test.ts` | 2 | 音频状态 |

### 8.3 Lint

```
$ pnpm lint
✖ 9 problems (0 errors, 9 warnings)
```

**结果：0 errors**（2026-10-13 复核）。9 个 warning 均为预先存在：5 个 `react-hooks/exhaustive-deps`（App / PlayerView / PlaylistView / SongDetailPanel）与 4 个 `no-console`（runtime / registry / helpers / logger），非本次整改引入。

---

## 九、合规状态

| 项 | 基线 | 现状 |
|----|------|------|
| 代码库携带真实歌曲 | `music/等一场不回来的雨.mp3`（ffmpeg 转码，无授权证明） | v2 仓库 `music/` 目录已移除或隔离 |
| mock-music WAV 伪装 | 5 个 RIFF/WAV 伪装 `.mp3` | v2 仓库无 `mock-music/` 目录 |
| 版权来源字段 | 无 | `Song.copyright` + ID3/FLAC/OGG/MP4 通配映射 |
| 授权持久化 | 静默持久化（`fs:open-directory` 自动 `authorizeDir`） | 显式确认 UI（`fs:authorize-directory` + SettingsView 内联确认条） |

---

## 十、遗留项

| 项 | 说明 | 优先级 |
|----|------|--------|
| 10 万级基准 C1–C6 | 纳入 CI 手动回归清单，尚未自动化 | P2 |
| `probeDurations` 失败文件无黑名单（基线 P1） | 已在 P1 批次完成 | — |
| M1 semver `>=` / `<` 误判 | 已在 P1 批次完成 | — |

**所有 P0 / P1 / P2 风险项均已修复，无遗留阻塞项。**

---

## 十一、构建与发布核对

### 构建版本信息（2026-10-13 复核，实际安装版本）

| 项 | 值 |
|----|-----|
| 应用名 | qingyan-music-player |
| 版本 | 2.0.0-alpha |
| 复核日期 | 2026-10-13 |
| Electron | 44.7.0（devDependency 声明 `^44.0.0`） |
| Node.js（dev） | 24.15.0 |
| Vite | 6.4.4 |
| TypeScript | 5.9.3 |
| zustand | 4.5.7（已归位 dependencies） |
| 包管理 | pnpm 11.7.0（`"type": "module"` 已启用） |

### 构建产出物（当前 dist/ 实测，2026-10-13）

| 文件 | 大小 | 说明 |
|------|------|------|
| `dist/electron/index.js` | 370.88 kB | 主进程入口 |
| `dist/electron/preload.js` | 3.41 kB | 预加载脚本 |
| `dist/renderer/app-lKAs626r.js` | 333.93 kB | React 应用 bundle |
| `dist/renderer/index-KysBiF9Z.js` | 1,382.31 kB | 主入口 bundle |
| `dist/renderer/mini-Cj14NDxt.js` | 30.60 kB | 迷你播放器 bundle |
| `dist/renderer/index-Cfvsj94t.css` | 10.50 kB | 全局样式 |
| `dist/src/renderer/index.html` | 1.33 kB | 主窗口 HTML |
| `dist/src/renderer/mini.html` | 1.28 kB | 迷你窗口 HTML |
| 静态资源 | ~9.3 kB | favicon / apple-touch-icon / webmanifest |

> 注：以上为工作区中最近一次构建留存的产物实测值（文件名含内容哈希）；发布前应执行 `pnpm build` 重新生成以确保与当前代码一致。

### 验证结果（2026-10-13 复核）

| 验证项 | 结果 |
|--------|------|
| `type-check` | ✅ 0 error |
| `lint` | ✅ 0 errors（9 warnings 预先存在） |
| `vitest run` | ✅ 310/310 passed（23 files） |
| `pnpm audit` | ⚠️ 1 moderate（`sprintf-js@<=1.1.3`，仅 electron-builder dev 传递依赖，GHSA-hp3w-g68c-fv3c） |
| `npm audit` | ⚠️ 不适用（pnpm 项目无 package-lock.json，以 `pnpm audit` 为准） |
| `electron-builder --win` | ✅ 2026-10-13 实测离线构建成功，产出 `青焰音乐日记 Setup 2.0.0-alpha.exe`（108.79 MB）+ `.blockmap` + `win-unpacked/青焰音乐日记.exe`（234.89 MB）。关键配置：`signAndEditExecutable: false` + `signExecutable: false` + `verifyUpdateCodeSignature: false`（跳过可执行资源编辑与安装/卸载程序签名）；网络受限时用 `--config.electronDist=<本地 44.7.0 zip>` 指向 `C:\Users\123\AppData\Local\electron\Cache\7b9ec...\electron-v44.7.0-win32-x64.zip` 绕过 44.7.0 下载（NSIS 工具链已在本地 cache）。脚本 `scripts/_run-builder.cjs` 已固化该流程 |

### 已识别问题（2026-10-13 状态）

| # | 问题 | 严重度 | 状态 |
|---|------|--------|------|
| 1 | pnpm 项目无 `package-lock.json` | 低 | 维持现状，安全审计统一使用 `pnpm audit` |
| 2 | `electron-builder --win` 沙箱受限 | 环境 | ✅ 已有可行解：`build.win.signAndEditExecutable: false` + `signExecutable: false` + `verifyUpdateCodeSignature: false`，网络受限时另需 `--config.electronDist` 指向本地 44.7.0 zip 离线绕过下载，2026-10-13 实测构建成功（`scripts/_run-builder.cjs` 固化） |
| 3 | Vite CJS 弃用警告 | 低 | ✅ 已消除：Vite 升级至 6.4.4 且 `package.json` 已启用 `"type": "module"` |
| 4 | ESLint MODULE_TYPELESS_PACKAGE_JSON 警告 | 低 | ✅ 已消除：`"type": "module"` 已添加 |
| 5 | `sprintf-js@1.1.3` 传递依赖（DoS，需 ≥1.1.4） | 中（dev only） | ⏳ 待 electron-builder 上游升级 `global-agent>roarr` 链路，暂不影响运行时与安装包运行 |

### pnpm audit 安全漏洞详情（2026-10-13 实测）

**总计：1 vulnerability（0 critical / 0 high / 1 moderate / 0 low）**

| 包 | 受影响版本 | 修复版本 | 依赖路径 | 说明 |
|----|-----------|---------|---------|------|
| `sprintf-js` | ≤1.1.3 | ≥1.1.4 | `electron-builder>app-builder-lib>@electron/get>global-agent>roarr>sprintf-js`（及 dmg-builder 同源链路） | DoS via unbounded precision specifiers（[GHSA-hp3w-g68c-fv3c](https://github.com/advisories/GHSA-hp3w-g68c-fv3c)） |

该漏洞仅存在于 **devDependency 的打包工具链**中，不进入应用运行时，也不随安装包分发。

#### 历史漏洞清零路径

| 动作 | 消除项 |
|------|--------|
| Electron 31.7.7 → **44.7.0** | 原 5 critical 中的 electron 链路、全部 electron high/moderate/low（webview WebWorker 集成、unquoted path、clipboard 崩溃等 CVE） |
| vitest 4.x 工具链（tinypool ≥2.x） | 原 critical：tinypool Prototype Pollution ×2、semver ReDoS |
| `sharp` 0.35.4 → **0.35.5** | 原 high：librsvg CVE-2026-96889 |
| `dompurify` **整体移除**（代码零引用冗余依赖） | 原 low：dompurify DOM XSS ×2；当前 package.json 已无该依赖 |
| brace-expansion / http-cache-semantics / source-map-js 等随 Electron 与工具链升级 | 原 high 项均已消除 |

### 发布就绪评估（2026-10-13）

- **dist/ 产出物**：✅ 完整（main + preload + renderer bundle 均在），但为历史构建留存，发布前应执行 `pnpm build` 刷新
- **安装包（NSIS）**：✅ 2026-10-13 实测离线构建成功（`build-20261013/青焰音乐日记 Setup 2.0.0-alpha.exe`，108.79 MB + `win-unpacked/青焰音乐日记.exe`，234.89 MB）；网络受限环境下可复用 `scripts/_run-builder.cjs` 流程重新生成
- **安全审计**：✅ 仅剩 1 项 dev 传递依赖 moderate，运行时零已知漏洞
- **代码质量**：✅ 所有 P0/P1/P2 修复项 + 二次回归项均通过，无阻塞项

---

## 十二、结论

- **P0 核心失效**（S1 连播统计错位 / S2 FLAC 块类型 / H1 mostPlayed / H2 ID3 4KB 截断 / P3 mock-music 伪装）：**全部修复**
- **P1 质量修复**（M1–M5 / P1 黑名单）：**全部修复**
- **P2 风险项**（C1–C3 / M7 / M8 / B1–B7 / M4A / OGG / Opus / 魔数嗅探）：**全部修复**
- **歌曲去重**（双维度：名称 + 时长）：**已实现并集成到 `enrichDurations`**
- **二次回归（2026-10-13）**：修复 2 项 P0 + 6 项 P1 + 3 项 P2，新增 main IPC 39 用例，详见第十三节
- **回归验证（2026-10-13）**：type-check 0 error · vitest 310/310（23 files）· lint 0 errors · pnpm audit 仅 1 项 dev moderate
- **构建产出物**：dist/ 完整，NSIS 安装包 2026-10-13 实测离线构建成功（108.79 MB），main + preload + renderer bundle 全部生成
- **架构评分提升**：基线 68（C+）→ 预期 85+（元数据解析 58→80、播放统计 52→80）

---

## 十三、二次回归批次（2026-10-13）

在首轮整改（269 用例基线）之后进行的追加审查与修复，全部经 `type-check` + 全量 `vitest` 验证。

### P0（2 项）

| 项 | 根因 | 修复 | 文件 |
|----|------|------|------|
| `audioStore.playPrev` 参数遮蔽 | `catch((err) => …)` 的 `err` 遮蔽外部日志函数，错误路径抛 TypeError | 形参改名 `e` | [audioStore.ts](file:///e:/music%20player/electron-v2/src/renderer/stores/audioStore.ts) |
| `tsconfig.json` 过期 include | include 列表含不存在的 `electron.vite.config.ts` | 移除该条目 | [tsconfig.json](file:///e:/music%20player/electron-v2/tsconfig.json) |

### P1（6 项）

| 项 | 修复 |
|----|------|
| zustand 依赖位置 | devDependencies → dependencies（运行时依赖） |
| `removeDuplicates` O(n²) | 改 `Set` O(n) 引用查找 |
| `updateDurations` 注释失真 | 修正为"单事务内逐条 update"的准确描述 |
| `@types/react(-dom)` 版本错配 | 19.x → 18.3.x，与 react 18.3.1 对齐 |
| dompurify 冗余依赖 | 代码零引用，整体移除（同时消除 2 项 XSS 审计告警） |
| stores barrel 缺导出 | `stores/index.ts` 补全 `usePlaylistStore` |

### P2（3 项修复 + 2 项核实为误报 + 1 项已知限制）

| 项 | 结论 |
|----|------|
| MusicLibrary `settings` 表冗余 | ✅ 移除 Dexie schema 中冗余的 `settings` 声明及各 version 块 |
| CSP `media-src` 冗余 `file:` | ✅ 移除（本地文件走 `local-media://` 协议），两个 HTML 同步 |
| AudioService 边界测试 | ✅ 新增 crossfade clamp、setBand 越界 2 个用例 |
| "audioStore persist 持久化瞬时状态" | ❌ 误报：已有 `partialize` 排除瞬时字段，未改动 |
| "PluginManager.destroy 未 reset" | ❌ 误报：已清理 plugins/enabledIds/eventBus 全部可变状态，未改动 |
| 自动更新签名校验 | ⏳ 已知限制：需运维侧提供签名证书与 update server 配置，非代码可独立闭环 |

### main 进程 IPC 测试（新增 39 用例）

新增 [ipcMainHandlers.test.ts](file:///e:/music%20player/electron-v2/tests/unit/ipcMainHandlers.test.ts)，覆盖：窗口控制、迷你窗控制、文件系统（目录/文件选择/扫描/stat/audio-header/封面保存）、歌词读取、托盘状态、`main:broadcast` 白名单、`mini:control` 白名单、`fs:*` 路径授权。沿用 [ipcFileDialogAuth.test.ts](file:///e:/music%20player/electron-v2/tests/unit/ipcFileDialogAuth.test.ts) 的 `vi.hoisted` + Map 捕获 `ipcMain.handle/on` mock 模式。

### 工具链升级（审计清零）

Electron 31.7.7 → 44.7.0、Vite 5.4.21 → 6.4.4、vitest → 4.1.11、sharp → 0.35.5、移除 dompurify；`pnpm audit` 由 82 项（5 critical）降至 **1 项 dev 传递依赖 moderate**。

### 遗留项（维持首轮结论）

- 10 万级基准 C1–C6 仍为 CI 手动回归清单，尚未自动化
- E2E：`test:e2e` 脚本与 Playwright 依赖已就绪，尚无真实用例
