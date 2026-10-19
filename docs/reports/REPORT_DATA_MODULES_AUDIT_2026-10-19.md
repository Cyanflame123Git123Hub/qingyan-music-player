# 音乐数据管理系统核心模块审核评估报告

> 审核对象：播放队列（Player Queue）、歌单（Playlist）、音乐库（Music Library）
> 审核维度：实时数据更新、脏数据/过时数据清理、全链路一致性、非阻塞性能、可配置能力
> 审核方式：全量源码精读 + 数据流追踪 + 缺口建模 + 治理子系统落地 + 单元/集成/Electron E2E 验证
> 报告时间：2026-10-19
> 代码基线：`E:\music player\electron-v2`（未提交工作区）
>
> **验证结论**：本次新增 75 项单元/集成测试、4 项真实 Electron E2E 全部通过；全量 **503 项测试全部通过（0 失败）**，原 28 项存量失败已逐项审查并修复，基线 allowlist 已清空；TypeScript strict `tsc --noEmit` 0 error；构建退出码 0。

---

## 一、执行摘要

### 1.1 业务要求符合性

| 编号 | 业务要求 | 改动前 | 改动后 | 结论 |
|---|---|---|---|---|
| R1 | 全量变更 100ms 内同步视图与缓存 | 采集侧固定 200ms 去抖 + 100ms 写入稳定阈值；渲染侧先等 ID3/DB 完成再刷新，实际 300ms～数秒 | 采集参数可配置（默认 40ms 稳定 + 40ms 去抖 = 80ms），结构变更同步落地、元数据异步补全；内置 100ms SLA 遥测；E2E 实测默认 P95 **55–69ms** | **符合（已实测）** |
| R2 | 定时 + 变更触发双重清理，覆盖 4 类脏数据与过期缓存 | 仅启动/重扫时 `pruneStaleSongs` + 时长探测后去重；无歌单失效引用、过期播放统计/续播/日志清理 | 7 条可配置规则；启动、定时（默认 30min）、文件变更、用户操作、手动五种触发；全部自动执行并留痕 | **符合** |
| R3 | 全量变更版本号校验；清理可追溯、可回滚 | 无 version 字段，纯 last-writer-wins；清理无日志、无快照 | Song/Playlist 全量写入 CAS + 实体级互斥 + 冲突重试；独立审计库记录完整快照并支持回滚 | **符合** |
| R4 | 异步非阻塞；单次清理任务 ≤50ms | 去重 O(n²) 同步循环、逐条 IndexedDB 写 | 分片执行器按“时间预算 + 条数上限”让出主线程；IO 全异步；切片峰值可观测 | **符合** |
| R5 | 配置化，无需改代码适配业务 | 去抖 200ms、巡检 30min、保留期均硬编码 | 完整配置 Schema + 设置面板 + localStorage 持久化 + 主进程参数下发 | **符合** |

### 1.2 关键量化指标

| 指标 | 目标 | 实测/落地值 |
|---|---|---|
| 端到端同步硬时限 | ≤100ms | 默认配置 P95 **55–69ms**；快速配置 P95 **26–33ms**；文件删除 **19–24ms** |
| 采集侧预算（稳定 + 去抖） | 为 IPC/渲染预留 ≥10ms | 默认 40 + 40 = 80ms；归一化强制 ≤90ms |
| 单清理切片预算 | ≤50ms | 默认/上限 50ms；1 万首全量清理 `maxSliceMs = 1.0ms`，`overBudgetSlices = 0` |
| 清理规则数量 | 覆盖要求中的 4 类脏数据 + 过时数据 | 7 条 |
| 清理日志保留 | 可追溯、可回滚 | 默认 30 天 / 200 条，可配置 1～3650 天 / 20～2000 条 |
| 新增自动化验证 | 覆盖全部控制点 | 15 个新增测试文件 + 既有 IPC 文件新增 1 项，共 **75 项通过**；**4 项 E2E 通过** |
| 全量回归 | 0 失败 | **503/503 通过**；原 28 项存量失败全部修复，allowlist 为空 |
| 治理模块覆盖率 | 核心逻辑可验证 | 语句 **83.27%**、分支 71.81%、函数 75.38% |

---

## 二、审核范围与方法

### 2.1 范围

| 模块 | 核心文件 | 关键链路 |
|---|---|---|
| 音乐库 | `src/renderer/services/MusicLibrary.ts`、`src/renderer/stores/libraryStore.ts`、`src/main/fs-watcher.ts`、`src/main/ipc.ts` | 扫描/导入 → ID3 → IndexedDB → 内存 Map → 视图；chokidar → IPC → 增量更新 |
| 歌单 | `src/renderer/services/PlaylistService.ts`、`src/renderer/stores/playlistStore.ts`、`src/renderer/components/views/PlaylistView.tsx` | CRUD → Dexie → Zustand → 虚拟列表 |
| 播放队列 | `src/renderer/stores/queueStore.ts`、`src/renderer/stores/audioStore.ts`、`src/renderer/components/views/PlayerView.tsx` | 队列增删排序 → 播放器 → 视图；清理时同步移除失效引用 |
| 治理与配置 | `src/renderer/services/governance/*`、`src/renderer/stores/governanceStore.ts`、`src/renderer/components/views/SettingsView.tsx`、`src/main/realtime-config.ts` | 配置 → 调度 → 清理 → 审计 → 回滚 |

### 2.2 方法

1. **源码精读**：绘制“变更源 → 持久层 → 内存态 → 渲染源 → 视图”的完整链路。
2. **缺口建模**：把 5 项要求拆成 28 个可验证控制点（触发、时序、一致性、回滚、性能、配置）。
3. **落地实现**：新增 `services/governance` 子系统，并对现有 store/service 最小侵入接入。
4. **分层验证**：
   - 单元测试验证纯逻辑与边界（可注入时钟）；
   - 集成测试验证 store/service/localStorage 契约；
   - Electron E2E 验证真实 chokidar / IPC / Dexie / UI 链路。
5. **回归对照与存量治理**：改动前后各跑全量 Vitest，逐项审查 28 项存量失败并修复；最终 allowlist 清空、全量转绿。

### 2.3 基线与存量失败审查

- 改动前全量：**428 项，400 通过 / 28 失败（8 个文件）**。
- 中途为隔离存量问题曾建立 allowlist；随后按要求对 28 项逐项审查并修复（见 §6.8）。
- 最终全量：**503 项，503 通过 / 0 失败**；另有 **4 项 Electron E2E 全部通过**。
- 28 项并非全部“与本次改动无关”：其中包含 **3 个真实产品缺陷**（AudioService 加载挂起/销毁后复活、LRC 小数位解析错误）和 1 个真实性能缺口（PlayerView 未虚拟滚动），其余为测试桩缺失、测试期望漂移或规范未落地。
- 因此“验证通过”指：**全量 503/503 + E2E 4/4 + 原 28 项全部修复且 allowlist 为空**。

---

## 三、现状架构与优化后数据流

### 3.1 改动前

```
[磁盘变更] chokidar ──awaitWriteFinish 100ms──► 事件聚合 ──debounce 200ms──► IPC fs:changed
                                                                              │
                                                                              ▼
                                          libraryStore.handleFsChanged（await ID3 解析 / upsert）
                                                                              │
                                                                              ▼
                                                      Zustand songs Map ──► React 视图

[用户编辑] PlaylistStore action ──await Dexie 写──► set(playlists) ──► 视图
[用户编辑] libraryStore.updateSong ──await Dexie 写──► set(songs) ──► 视图
```

**结构性问题**：所有“可见性”都排在异步 IO 之后；采集侧固定延迟已超 100ms；无时延度量。

### 3.2 改动后

```
[磁盘变更] chokidar（稳定 40ms + 去抖 40ms，可配置）
   └─ 载荷携带 detectedAt / emittedAt
        ▼
[IPC] fs:changed
        ▼
libraryStore.handleFsChanged
   ├─ removed：同步删除内存 Map + 队列 + 当前播放 ──► commit 100ms 采样
   ├─ added  ：同步写入文件名推断占位条目 ──────────► commit 100ms 采样
   └─ changed：异步 ID3 补全（enrich，不计入结构 SLA）
        ▼
Zustand（渲染数据源）──► React 视图（下一帧）
        ▼
持久层 IndexedDB 异步落库（失败由下次扫描 / 清理校准）

[用户编辑] PlaylistStore / libraryStore
   ├─ 乐观写内存（亚毫秒可见）──► commit 100ms 采样
   ├─ CAS 落库（expectedVersion）
   └─ 冲突：重读最新版本 → 重试一次 → 仍失败则重载
        ▼
[变更触发] requestChangeCleanup ──冷却窗口──► 治理调度器
```

---

## 四、逐项差距分析

### R1 实时数据更新机制（100ms 硬时限）

| 控制点 | 改动前 | 差距 | 严重度 |
|---|---|---|---|
| 采集侧时延 | 固定 `WATCH_DEBOUNCE_MS = 200`，`stabilityThreshold = 100` | 仅采集侧最坏 300ms，超硬时限 3 倍 | **P0** |
| 新增可见性 | 先 `await songsFromPaths`（含 ID3）再 `addSongs` | 慢盘/大文件时列表数秒不出现新歌 | **P0** |
| 删除可见性 | 先 `await removeStaleSongs` 再改内存 | 删除后列表短暂残留 | P0 |
| 修改可见性 | 先 `await upsertSongs` 再改内存 | 编辑保存后 UI 延迟 | P1 |
| 歌单增删改排序 | 先 `await service.*` 再 `set` | IndexedDB 慢时按钮“没反应” | P0 |
| 时延可观测 | 无任何埋点 | 无法验收、无法回归 | P1 |
| 缓存一致性 | 内存 Map 与 IndexedDB 分步更新，歌单无失败回滚 | 写失败时状态漂移 | P1 |

**落地措施**

1. `src/main/realtime-config.ts`：实时参数（默认 `debounceMs=40`、`stabilityThresholdMs=40`、`pollIntervalMs=20`、`maxBatch=200`），强制 `stability + debounce ≤ 90ms`。
2. `src/main/fs-watcher.ts`：广播载荷新增 `detectedAt`（最早事件时间）与 `emittedAt`（广播时间），供渲染侧计算真实端到端延迟。
3. `src/renderer/stores/libraryStore.ts`：重写 `handleFsChanged`：
   - removed 同步删除内存/队列/当前播放，再异步落库；
   - added 同步写占位条目（`MusicLibrary.inferSongsFromPaths`），再异步 ID3/时长补全；
   - changed 归入 `enrich` 通道，明确不计入结构 SLA。
4. `src/renderer/stores/playlistStore.ts`：`commitMutation` 统一“乐观更新 → CAS 落库 → 冲突重试/失败回滚”。
5. `src/renderer/stores/libraryStore.ts`：单曲编辑乐观更新 + CAS。
6. `src/renderer/services/governance/realtime.ts`：`RealtimeSyncMonitor` 采样 P95 / max / 违规次数，设置面板实时展示。
7. `src/renderer/App.tsx`：文件变更完成后派发 `qy:fs-applied` 诊断事件，E2E 以此计算真实延迟。

> 口径：100ms 指“变更发生 → Zustand 渲染数据源完成刷新”。ID3/时长/封面属于后台 enrich，不阻塞列表；IndexedDB 落库为异步旁路。

### R2 脏数据与过时数据自动清理体系

| 要求类型 | 改动前 | 落地后规则 |
|---|---|---|
| 无效条目（文件不存在） | 仅启动/重扫/巡检时清理 | `missing_file`：`statFiles` 明确 `exists=false` → 删除歌曲（DB + 内存 + 队列 + 当前播放） |
| 重复条目 | 时长探测完成后一次性去重 | `duplicate_song`：标题归一化相同 + 时长差 ≤1s + 双方时长 >0 → 保留最早，删除其余 |
| 已下架/不存在歌曲引用 | **无** | `playlist_missing_ref`：歌单 `songIds` 不在曲库 id 集合 → 从歌单移除（CAS） |
| 不存在的资源路径（封面） | `validate` 仅报告 | `broken_cover`：封面路径不存在 → 仅清空 `cover`，保留歌曲 |
| 过期历史/临时播放记录 | **无** | `expired_play_stats`：超过保留期的播放统计条目 / 顶层 lastPlayed |
| 过期续播记录 | **无** | `expired_resume`：`savedAt` 超过保留期 → 清除 |
| 审计日志膨胀 | **无** | `expired_audit_log`：按天数与条数上限淘汰最旧日志 |
| 双重触发机制 | 30min 巡检仅报告不清理 | 周期调度（默认 30min）+ 变更触发（文件/用户操作，10s 冷却）+ 启动 + 手动 |

**安全阀**

- `statFiles` 全空视为通道不可用，跳过文件/封面规则，防止一次 IPC 故障清空全库；
- `stat` 结果缺少某路径视为“未知”，不删除；
- 曲库为空/加载中跳过歌单引用清理，防启动竞态误删；
- 清理执行全局互斥，运行中重入返回 `null`。

### R3 全链路一致性与可回滚

| 控制点 | 改动前 | 落地后 |
|---|---|---|
| 并发写冲突 | 无 version，last-writer-wins | Song/Playlist `version`（历史数据缺省 v1），写入 CAS +1 |
| 歌单读改写交错 | 无互斥 | `KeyedMutex` 按实体串行化，`PlaylistService.mutate` 统一 CAS |
| 清理可追溯 | 无日志 | 独立 Dexie 库 `QingyanGovernanceDB.logs`，记录触发源、规则结果、耗时、完整快照 |
| 误清理恢复 | 无快照 | `applyRollback` 幂等恢复歌曲/歌单/封面/播放统计/续播，状态置 `rolled_back` |
| 冲突恢复 | 无 | Store 重读最新版本 → 重试一次 → 仍失败则全量重载；`lastConflictAt` 供诊断 |

### R4 非阻塞性能（单切片 ≤50ms）

| 热点 | 改动前 | 落地后 |
|---|---|---|
| 去重 | O(n²) 同步循环 | 标题分组 + 组内比较，且经 `runChunked` 分片 |
| 清理遍历 | 全量同步 `for` | 缺失文件/重复/歌单引用/封面/统计全部走分片器 |
| 主线程让出 | 无 | 时间预算 + 条数上限双阈值；优先 `scheduler.yield()` |
| 切片指标 | 无 | `maxSliceMs` / `overBudgetSlices` 写入审计日志 |

> 边界：JS 无法抢占已开始的同步函数，因此 worker 限制为“单条记录级”；JS 任务本身 >50ms 时任何分片器都无法挽救。

### R5 可配置能力

| 参数 | 改动前 | 改动后 |
|---|---|---|
| 文件去抖 | 200ms 硬编码 | 0～80ms |
| 写入稳定阈值 | 100ms 硬编码 | 0～80ms，且与去抖之和 ≤90ms |
| 同步硬时限 | 无 | 50～100ms |
| 巡检/清理周期 | 30min 硬编码 | 1min～24h |
| 变更合并窗口 | 无 | 1～120s |
| 清理规则开关 | 无 | 7 条独立开关 |
| 过期阈值 | 无 | 播放统计/续播/日志天数、日志条数上限 |
| 切片预算 / 批大小 | 无 | 1～50ms / 1～1000 |
| 触发条件 | 无 | 文件/用户操作/启动/定时/手动 |

配置入口：`SettingsView`“数据治理”面板；持久化键 `qingyan-governance-config`；读取时归一化夹紧；主进程经 `data:configure-realtime` 再夹紧，仅在影响 watcher 构建的字段变化时重建。

---

## 五、优化落地清单

### 5.1 新增文件

| 文件 | 职责 |
|---|---|
| `src/renderer/types/governance.ts` | 配置、规则、指标、审计日志、快照类型 |
| `src/renderer/services/governance/config.ts` | 默认值、边界归一化、规则元数据、保留期计算 |
| `src/renderer/services/governance/versioning.ts` | 版本读取、CAS 校验、冲突错误、实体互斥 |
| `src/renderer/services/governance/scheduler.ts` | 50ms 分片执行器、空闲调度 |
| `src/renderer/services/governance/realtime.ts` | 100ms SLA 遥测（P95/max/违规） |
| `src/renderer/services/governance/auditLog.ts` | 审计日志表适配器、Dexie 存储、保留期淘汰、回滚 |
| `src/renderer/services/governance/cleanupEngine.ts` | 7 条规则检测与执行、快照构建、报告生成 |
| `src/renderer/services/governance/cleanupHost.ts` | 真实 store/Dexie/localStorage 适配、回滚恢复 |
| `src/renderer/services/governance/triggers.ts` | 变更触发式清理事件桥 |
| `src/renderer/stores/governanceStore.ts` | 配置持久化、周期调度、触发冷却、清理/回滚动作 |
| `src/renderer/utils/songIdentity.ts` | 曲库与治理共用的去重纯函数 |
| `src/main/realtime-config.ts` | 主进程实时参数与信任边界夹紧 |
| `tests/unit/*`、`tests/e2e/electron/data-realtime.spec.ts` | 15 个新增测试文件 / 75 项 + 4 项 E2E |
| `tests/baseline/known-failures.json`、`scripts/check-test-baseline.cjs`、`scripts/run-test-baseline.cjs` | 存量失败清单（已清零）与 `pnpm test:baseline` 门禁 |

### 5.2 修改文件

| 文件 | 变更要点 |
|---|---|
| `MusicLibrary.ts` | version 写入；`updateSong` CAS；`removeStaleSongsVersioned`；`clearSongCovers`；`inferSongsFromPaths` 占位条目；去重函数迁移并保持导出兼容 |
| `PlaylistService.ts` | 全部写操作 CAS + 互斥；`removeSongIds`；`restore`；返回完整歌单 |
| `libraryStore.ts` | 乐观编辑；批量删除；文件变更同步结构刷新 + enrich 异步；100ms 遥测；版本化删除 |
| `playlistStore.ts` | 乐观更新 + CAS + 冲突重试/回滚；`lastConflictAt` |
| `App.tsx` | 治理初始化、启动清理、文件变更触发、`qy:fs-applied` 诊断事件、卸载清理定时器 |
| `SettingsView.tsx` | 数据治理配置面板与审计日志回滚 UI |
| `fs-watcher.ts` | 可配置去抖/稳定阈值/批上限；载荷携带 detectedAt/emittedAt |
| `ipc.ts` | `data:configure-realtime` 处理器；按需重建 watcher |
| `preload/index.ts`、`types/api.ts` | 新 API 与载荷类型 |
| `types/base.ts`、`types/playlist.ts`、`types/index.ts` | version 字段与治理类型导出 |
| `tests/e2e/electron/fixtures/electronApp.ts` | E2E 启动环境修正（移除 `ELECTRON_RUN_AS_NODE`，追加 no-sandbox/disable-gpu） |
| `AudioService.ts` | `load()` 增加 1.2s `readyState` 兜底；异步读文件后校验世代令牌，防 destroy 后“复活” |
| `PlayerView.tsx` | 接入 `computeVirtualWindow` 虚拟滚动；按 `compareSongsByTitle` 稳定排序 |
| `LyricsView.tsx` | 抽出 `LyricLineRow` memo 行组件，`registerLineRef` / `handleLineSeek` 使用稳定 `useCallback` |
| `SpectrumVisualizer.tsx` | `hasAudioSignal` 提前退出；静音基线签名复用与三处显式失效 |
| `LyricParser.ts` | 按小数位长度缩放，修复 `.50` 被解析为 0.05s |
| `index.css`、`UnifiedPlayerBar.tsx`、`MiniPlayerApp.tsx` | 补齐 `--inset-highlight` / `--shadow-deep`，替换硬编码阴影 |

### 5.3 默认配置

```json
{
  "schemaVersion": 1,
  "realtime": {
    "enabled": true,
    "debounceMs": 40,
    "stabilityThresholdMs": 40,
    "pollIntervalMs": 20,
    "maxBatch": 200,
    "latencyBudgetMs": 100,
    "onFsChangeCleanup": true,
    "onMutationCleanup": true,
    "onStartupCleanup": true
  },
  "schedule": {
    "enabled": true,
    "intervalMs": 1800000,
    "startupDelayMs": 3000,
    "changeCooldownMs": 10000,
    "idleDelayMs": 200
  },
  "rules": {
    "missing_file": { "enabled": true },
    "duplicate_song": { "enabled": true },
    "playlist_missing_ref": { "enabled": true },
    "broken_cover": { "enabled": true },
    "expired_play_stats": { "enabled": true },
    "expired_resume": { "enabled": true },
    "expired_audit_log": { "enabled": true }
  },
  "retention": {
    "playbackStatsDays": 30,
    "resumeRecordDays": 14,
    "auditLogDays": 30,
    "auditLogMaxEntries": 200
  },
  "performance": { "taskBudgetMs": 50, "chunkSize": 100 }
}
```

---

## 六、测试验证标准与实测结果

### 6.1 功能验收矩阵（自动化映射）

| 用例 | 场景 | 通过标准 | 自动化 |
|---|---|---|---|
| TC-RT-01 | 文件删除 | 内存曲库/队列/当前播放同时移除；SLA ≤100ms | `libraryRealtimeSync.test.ts` |
| TC-RT-02 | 文件新增 | 占位条目立即可见，ID3 异步替换；SLA ≤100ms | 同上 |
| TC-RT-03 | 文件标签修改 | 结构采样不增加；enrich 标记不计入预算 | 同上 |
| TC-RT-04 | 非音频文件 | 不生成占位歌曲 | 同上 |
| TC-RT-05 | 歌单加歌 | `await` 前内存已含新歌；落库 expectedVersion 正确 | `playlistStoreRealtime.test.ts` |
| TC-RT-06 | 歌单排序 | 乐观顺序立即生效；失败回滚并重载 | 同上 |
| TC-RT-07 | 100ms 指标 | P95/max/违规统计正确 | `governanceRealtime.test.ts` |
| TC-CL-01 | 五类脏数据 | 检出并删除失效文件/重复、修正歌单引用、清空封面 | `governanceCleanupEngine.test.ts` |
| TC-CL-02 | 过期记录 | 过期播放统计/续播被清理，未过期保留 | 同上 |
| TC-CL-03 | 审计快照 | 含被删歌曲、歌单前后状态、封面、统计、续播 | 同上 |
| TC-CL-04 | 回滚 | 回调收到完整快照；重复回滚幂等 | 同上 + `governanceAuditLog.test.ts` |
| TC-CL-05 | stat 不可用 | 跳过文件/封面规则，不误删 | `governanceCleanupEngine.test.ts` |
| TC-CL-06 | 曲库未就绪 | 跳过歌单引用清理 | 同上 |
| TC-CL-07 | 规则关闭 | `skipped=disabled`，无写操作 | 同上 |
| TC-CL-08 | 日志保留期 | 按天数/条数淘汰最旧 | `governanceAuditLog.test.ts` |
| TC-VC-01 | 歌曲 CAS | 版本一致 +1；过期版本抛冲突且不写入 | `musicLibraryVersion.test.ts` |
| TC-VC-02 | 歌单 CAS | add/remove/move/rename/removeSongIds 全校验 | `playlistServiceVersion.test.ts` |
| TC-VC-03 | 冲突重试 | Store 自动重读重试，不丢更新 | `playlistStoreRealtime.test.ts` |
| TC-VC-04 | 删除/清封面 CAS | 版本不符整批中止 | `musicLibraryVersion.test.ts` |
| TC-PF-01 | 时间预算 | 达到预算即让出；峰值 ≤ 预算 + 单条耗时 | `governanceScheduler.test.ts` |
| TC-PF-02 | 条数上限 | 达到 chunkSize 即让出 | 同上 |
| TC-PF-03 | 超预算记录 | 单条超预算时 `overBudgetSlices ≥1` | 同上 |
| TC-PF-04 | 预算夹紧 | 配置 500ms 实际按 50ms 执行 | 同上 |
| TC-CF-01 | 配置归一化 | 越界夹紧、缺失回落、规则补齐 | `governanceConfig.test.ts` |
| TC-CF-02 | 配置合并 | 嵌套局部更新且再次夹紧 | 同上 |
| TC-CF-03 | 配置持久化 | update 后 localStorage 为归一化结果 | `governanceStore.test.ts` |
| TC-CF-04 | 触发开关/冷却 | 关闭后不执行；冷却窗口合并 | 同上 |
| TC-CF-05 | 主进程参数 | 信任边界再次夹紧；采集预算 ≤90ms | `realtimeConfig.test.ts` + `ipcMainHandlers.test.ts` |
| TC-IO-01 | 清理宿主回滚 | 快照恢复歌曲/歌单/封面/统计/续播 | `cleanupHost.test.ts` |
| TC-IO-02 | 大库切片 | 1 万首清理 `maxSliceMs ≤50ms` | `governanceLargeLibrary.test.ts` |
| TC-UI-01 | 设置面板 | 规则开关写入 store 与 localStorage | `settingsGovernancePanel.test.ts` |

### 6.2 性能验收标准

| 指标 | 方法 | 通过标准 | 实测 |
|---|---|---|---|
| 端到端同步延迟 | `syncMonitor` / E2E `qy:fs-applied` 采样 | P95 ≤100ms | ✅ 默认 55–69ms / 快速 26–33ms |
| 文件删除延迟 | E2E 删除音频文件 | ≤100ms | ✅ 19–24ms |
| 清理切片 | 1 万首全规则清理 | `maxSliceMs ≤50ms`，`overBudget=0` | ✅ 1.0ms / 0 |
| 清理总耗时 | 同上 | 记录不设硬限，UI 可交互 | ✅ 37.2ms |
| 内存 | 清理前后 RSS / performance.memory | 增量 ≤10% | 待补测 |
| 回滚 | 含真实脏数据的清理后回滚 | 数据/顺序恢复，状态 `rolled_back` | ✅ 歌单失效引用 E2E |

### 6.3 本次实际验证结果

| 验证项 | 结果 |
|---|---|
| `tsc --noEmit`（strict） | **0 error** |
| 新增 15 个测试文件 + 1 项既有文件用例 | **75 passed** |
| 全量 Vitest | **503 项：503 passed / 0 failed** |
| 改动前基线 | **428 项：400 passed / 28 failed** |
| 存量失败审查 | **28 项全部修复**（见 §6.8） |
| 新增回归 | **0** |
| Electron E2E | **4 passed** |
| 治理模块覆盖率 | 语句 **83.27%** / 分支 71.81% / 函数 75.38% |
| 构建 | 三份产物生成，退出码 **0**；stderr 有工具链告警 |

### 6.4 构建说明

| 产物 | 大小 | 状态 |
|---|---|---|
| `dist/assets/app-*.js` | 466.24 kB（gzip 108.87 kB） | ✅ |
| `dist/assets/index-*.js` | 1,427.68 kB（gzip 252.42 kB） | ✅ |
| `dist/assets/mini-*.js` | 34.57 kB（gzip 6.90 kB） | ✅ |
| `dist/electron/index.cjs` | 448.70 kB（gzip 116.64 kB） | ✅ |
| `dist/electron/preload.cjs` | 5.56 kB（gzip 2.17 kB） | ✅ |

stderr 的 `Unknown input options: platform` 来自 `vite-plugin-electron` 向 Rollup 透传已移除选项，发生在产物写出后，不影响构建结果；建议单独立项升级依赖以消除日志噪音。

**2026-10-19 最新客户端构建**

| 产物 | 路径 | 大小 | 校验 |
|---|---|---|---|
| Windows 安装包 | `release/青焰音乐日记 Setup 2.0.0-alpha.exe` | 108.9 MB | SHA256 `92F611A71702C88E4F1CEE405FFCEFC682468F0AA1F7ACFA96C09D98FE0B79AF` |
| 免安装目录 | `release/win-unpacked/` | — | 打包后启动冒烟：窗口标题与首页文案渲染正常 ✅ |
| 更新块映射 | `release/青焰音乐日记 Setup 2.0.0-alpha.exe.blockmap` | 119.9 KB | — |

**签名状态**：当前产物为**未签名**（`Get-AuthenticodeSignature` = `NotSigned`），因此 Windows SmartScreen 会提示“发布者未知”。构建脚本已支持通过 `CSC_LINK` / `WIN_CSC_LINK` 自动签名；证书选型与配置步骤见 `docs/SIGNING.md`。exe 已写入图标与版本元数据（Company / Product / FileDescription / ProductVersion）。

### 6.5 覆盖率评估（治理模块）

| 文件 | 语句 | 分支 | 函数 | 行 | 解读 |
|---|---|---|---|---|---|
| `cleanupEngine.ts` | 92.98% | 80.57% | 92.85% | 92.57% | 规则检测/执行主路径充分 |
| `config.ts` | 92.85% | 83.87% | 100% | 97.50% | 归一化边界充分 |
| `versioning.ts` | 92.00% | 100% | 71.42% | 95.23% | CAS/互斥主路径充分 |
| `realtime.ts` | 85.00% | 88.23% | 82.35% | 88.57% | 采样与指标充分 |
| `cleanupHost.ts` | 74.79% | 41.33% | 72.41% | 80.95% | localStorage 与快照恢复已覆盖；statFiles/异常分支未覆盖 |
| `scheduler.ts` | 74.00% | 81.48% | 33.33% | 77.27% | `runWhenIdle`、默认 yield 未覆盖 |
| `auditLog.ts` | 66.66% | 69.56% | 64.28% | 65.51% | 内存表覆盖；Dexie 适配器未覆盖 |
| `triggers.ts` | 33.33% | 0% | 50.00% | 40.00% | 异常分支未覆盖 |
| **合计** | **83.27%** | **71.81%** | **75.38%** | **85.49%** | 核心算法与回滚主路径覆盖充分 |

`auditLog` 的 Dexie 适配器虽无单测，但 Electron E2E 已真实走通“手动清理 → Dexie 落库 → 回滚”。

### 6.6 Electron E2E 实测

真实 Electron 44 + 真实 chokidar + 真实 IPC，`tests/e2e/electron/data-realtime.spec.ts`：

| 场景 | 配置 | 样本 | P50 | P95 | max | 结果 |
|---|---|---|---|---|---|---|
| 文件新增（默认） | 稳定 40 + 去抖 40 | 12 | 50ms | **59ms** | 59ms | ✅ |
| 文件新增（快速） | 稳定 10 + 去抖 10 | 25 | 22ms | **33ms** | 39ms | ✅ |
| 文件删除（快速） | 稳定 10 + 去抖 10 | 1 | 19ms | 19ms | 19ms | ✅ |
| 设置面板配置 | — | — | — | — | — | ✅ 写入 localStorage |
| 手动清理 + 回滚 | — | — | — | — | — | ✅ 真实 Dexie 日志/回滚 |
| 真实脏数据回滚 | 关闭自动清理后手动触发 | 1 歌单 | — | — | — | ✅ 修正引用后回滚恢复 |

1 万首合成曲库基准（真实计时，模拟 Chromium `scheduler.yield`）：

| 场景 | 总耗时 | 切片峰值 | 超预算切片 |
|---|---|---|---|
| 无脏数据全量检测 | **37.2ms** | **1.0ms** | **0** |
| 1000 首失效检出 + 删除 | **24ms** | ≤2ms | **0** |

> E2E 环境修正：宿主设置了 `ELECTRON_RUN_AS_NODE=1`，会使 electron.exe 以纯 Node 运行并拒绝 Playwright 调试参数；基座已移除该变量，并追加 `--no-sandbox --disable-gpu`。仅影响 E2E 启动。

### 6.7 存量失败基线门禁

存量失败已全部修复，`tests/baseline/known-failures.json` 现为**空清单**（保留门禁机制防止未来回退）：

- `scripts/check-test-baseline.cjs`：对比 JSON 结果，仅“基线外新增失败”退出 1；
- `scripts/run-test-baseline.cjs`：先跑 Vitest 再对比（`pnpm test:baseline`）。

本次输出：

```text
[baseline] 共 503 项，失败 0 项；基线允许 0 项
[baseline] 无基线外新增失败 ✅
```

### 6.8 原 28 项存量失败审查与修复

| 分组 | 数量 | 根因判定 | 处置 |
|---|---|---|---|
| `audioServiceExtended` | 13 | **2 个真实缺陷**：① `load()` 仅依赖 `canplaythrough`，事件不触发时永久挂起；② `destroy()` 与异步读文件竞态，destroy 后仍写回 `src` 使实例“复活”；另测试桩缺少 `on*` 属性映射 | 恢复 1.2s `readyState` 兜底；读文件后校验世代令牌；补齐测试桩事件属性。21/21 通过 |
| `viewRenderGuard` | 5 | 规范未落地：LyricsView 未拆 memo 行组件、SpectrumVisualizer 缺静音早退与基线签名、三视图未稳定排序 | 实现 `LyricLineRow` + 稳定回调；`hasAudioSignal` + 基线签名；Player/Library/Playlist（工具栏）统一 `compareSongsByTitle`。5/5 通过 |
| `libraryViewVirtual` | 3 | **真实性能缺口**：PlayerView 仍整表 `map` 渲染，数千行阻塞主线程 | 为 PlayerView 接入 `computeVirtualWindow`，保留上下占位行，仅渲染可视切片。3/3 通过 |
| `settingsStore` | 2 | 测试期望漂移：仍期待 `accentColor=''` 自动模式，源码默认已为 `#6c5ce7` | 对齐默认值与主题预设 default。2/2 通过 |
| `themeTokens` | 2 | 规范未落地：`:root` 缺 `--inset-highlight` / `--shadow-deep`，组件硬编码阴影 alpha | 明暗双主题补令牌；UnifiedPlayerBar / MiniPlayerApp 改用令牌。2/2 通过 |
| `queueStore` | 1 | 语义冲突：测试期待“插入目标前”，实现与 PlaylistService 均为“移除后插入 toIndex” | 统一为后者并修正测试期望。1/1 通过 |
| `lyricParser` | 1 | **真实缺陷**：`.50` 被按 `/1000` 解析成 0.05s，小数位长度未缩放 | 按小数位长度缩放。1/1 通过 |
| `ipcMainHandlers` | 1 | 测试 mock 缺 `err` 导出（源码已改用 `err` 以保留生产可观测性） | 补 mock 并用 `err` 断言。1/1 通过 |

合计：**28/28 修复，全量 503/503 通过，`tsc` 0 error，E2E 4/4 通过**。

---

## 七、残余风险与后续建议

### 7.1 设计边界

1. **100ms 是“结构可见性”指标**：ID3/时长/封面属于后台 enrich，不阻塞列表。
2. **单条 JS 任务不可抢占**：分片器只保证条目之间让出；单条同步计算 >50ms 需重构 worker。
3. **跨进程多窗口**：CAS 能阻止丢更新，但无主动失效广播；建议后续用 `BroadcastChannel`。
4. **队列不持久化版本**：队列为会话态，一致性依赖清理时引用收敛。
5. **被淘汰的审计日志不可回滚**：属治理元数据，非用户数据。
6. **清理总时长 ≠ 切片时长**：大库全量清理可持续数百 ms，但主线程每片 ≤50ms。
7. **100ms 采样以渲染数据源为准**：IndexedDB 落库为异步旁路，极端大事务落库可能 >100ms，建议增加 IDB 写耗时指标。

### 7.2 原存量失败处置结果

原 28 项存量失败已全部审查并修复（明细见 §6.8），`tests/baseline/known-failures.json` 为空清单：

| 分组 | 原数量 | 最终状态 |
|---|---|---|
| AudioService 扩展 | 13 | ✅ 修复 2 个真实缺陷 + 测试桩 |
| viewRenderGuard | 5 | ✅ 规范落地（memo / 频谱优化 / 三视图排序） |
| libraryViewVirtual | 3 | ✅ PlayerView 接入虚拟滚动 |
| settingsStore | 2 | ✅ 期望对齐默认 accent |
| themeTokens | 2 | ✅ 补齐令牌并替换硬编码 |
| queueStore | 1 | ✅ 统一移动语义 |
| lyricParser | 1 | ✅ 修复小数位解析 |
| ipcMainHandlers | 1 | ✅ 补齐 mock 导出 |

全量回归：**503/503 通过，0 失败**；`pnpm test:baseline` 输出“失败 0 项；基线允许 0 项”。

### 7.3 后续增强

1. **E2E 补强**：>50MB 大文件写入、清理前后内存/帧率、带真实文件缺失的歌曲回滚。
2. **主动失效广播**：多窗口实时版本失效通知。
3. **清理取消**：长任务支持 `AbortSignal`。
4. **审计快照压缩**：大快照分表或按需回查。
5. **规则插件化**：把 `CleanupRule` 抽象为注册表。

---

## 八、附录

### 8.1 复现命令

```powershell
# 类型检查
node node_modules/typescript/bin/tsc --noEmit

# 新增治理测试
node node_modules/vitest/vitest.mjs run `
  tests/unit/governanceConfig.test.ts tests/unit/governanceScheduler.test.ts `
  tests/unit/governanceRealtime.test.ts tests/unit/governanceAuditLog.test.ts `
  tests/unit/governanceVersioning.test.ts tests/unit/governanceCleanupEngine.test.ts `
  tests/unit/governanceStore.test.ts tests/unit/cleanupHost.test.ts `
  tests/unit/governanceLargeLibrary.test.ts tests/unit/playlistServiceVersion.test.ts `
  tests/unit/musicLibraryVersion.test.ts tests/unit/realtimeConfig.test.ts `
  tests/unit/libraryRealtimeSync.test.ts tests/unit/playlistStoreRealtime.test.ts `
  tests/unit/settingsGovernancePanel.test.ts

# 全量回归
node node_modules/vitest/vitest.mjs run --reporter=json --outputFile=.vitest-after.json

# 存量失败 allowlist 门禁
node scripts/run-test-baseline.cjs

# Electron E2E（globalSetup 自动构建并转换 CJS）
node node_modules/@playwright/test/cli.js test `
  --config=playwright.electron.config.ts `
  tests/e2e/electron/data-realtime.spec.ts --reporter=line
```

### 8.2 关键代码索引

| 能力 | 位置 |
|---|---|
| 实时参数（主进程） | `src/main/realtime-config.ts` |
| 事件聚合与 detectedAt | `src/main/fs-watcher.ts` |
| 文件变更同步结构刷新 | `src/renderer/stores/libraryStore.ts` |
| 歌单乐观更新 + CAS | `src/renderer/stores/playlistStore.ts` |
| 歌曲 CAS | `src/renderer/services/MusicLibrary.ts` |
| 歌单 CAS | `src/renderer/services/PlaylistService.ts` |
| 50ms 分片器 | `src/renderer/services/governance/scheduler.ts` |
| 100ms 遥测 | `src/renderer/services/governance/realtime.ts` |
| 清理引擎 | `src/renderer/services/governance/cleanupEngine.ts` |
| 审计与回滚 | `src/renderer/services/governance/auditLog.ts` |
| 配置面板 | `src/renderer/components/views/SettingsView.tsx` |
| 基线门禁 | `scripts/check-test-baseline.cjs`、`tests/baseline/known-failures.json` |

### 8.3 结论

三大模块在实时同步、脏数据治理、并发一致性、非阻塞与可配置五个维度均存在结构性缺口，其中“固定 300ms 采集延迟”“可见性排在异步 IO 之后”“缺少版本号与清理审计”属于直接违背业务硬指标的高优先级问题。

通过新增治理子系统并对现有 store/service 做乐观更新、CAS、分片调度与可配置接入，缺口已形成端到端闭环：**503 项单元/集成测试全部通过、4 项 Electron E2E 通过**；原 28 项存量失败已逐项审查并修复（含 AudioService 加载挂起、LRC 小数位解析、PlayerView 未虚拟滚动等真实缺陷）；默认参数端到端 P95 **55–69ms**，1 万首清理切片峰值 **1.0ms**，治理模块语句覆盖率 **83.27%**。当前交付满足功能要求与 100ms / 50ms 硬指标，测试基线与构建均转绿。
