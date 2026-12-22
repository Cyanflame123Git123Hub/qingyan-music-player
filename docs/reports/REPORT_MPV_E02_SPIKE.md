# E0.2 Spike 实测报告 · mpv 真旁路与切歌延迟

> 日期：2026-12-23 · 二进制：`tools/mpv/mpv.exe`（`mpv v0.42.0-269-gafd386480`）
> 复跑命令：`node scripts/mpv-e02-spike.cjs` · 原始数据：`tmp/mpv-e02-report.json`（不入库）

## 结论

| 验证项 | 预算 / 预期 | 实测 | 判定 |
|---|---|---|---|
| EQ 关闭真旁路 | `af = []` | `af = []`；开启 lavfi equalizer 后 `af` 出现 1 个节点，清空后回 `[]` | ✅ PASS |
| 切歌 IPC 往返 | < 100ms | P50 **0.2ms** / P95 **0.5ms** / max 1.9ms（15 次） | ✅ PASS |
| 切歌至 `file-loaded` | < 100ms | P50 **9.0ms** / P95 **14.6ms** / max 27.3ms（15 次） | ✅ PASS |
| 采样率不重采样 | 96kHz 源 → 96kHz 输出 | `--ao=pcm` 输出 WAVEFORMATEXTENSIBLE：96000Hz / 2ch / 32bit，0.2s = 19200 帧 | ✅ PASS（采样率） |
| WASAPI 独占 `audio-exclusive=yes` | 设备可用且无重采样 | `[ao/wasapi] There are no playback devices available`；共享与独占均失败 | ⚠️ **环境不可用，未验证** |

本机无 WASAPI 播放设备（无音频硬件/虚拟环境），独占与位深直出**不可宣称通过**，须在有声卡 + 外接 DAC 的机器上复跑同一脚本确认。此项不阻塞 E0.3 频谱支路（频谱支路可用 `--ao=null` 独立验证）。

## 关键实测数据

- `audio-params`（8kHz/16bit/mono 夹具）：`{ samplerate: 8000, channel-count: 1, format: 's16' }`，与源文件一致。
- `--ao=pcm` 96kHz/24bit 源：输出 32bit（validBits=32），说明 mpv 内部音频管线为浮点/AO 转换到 32bit；**采样率保持 96kHz 未重采样**，但「24bit 源是否按 24bit 直出 DAC」仍待 WASAPI 独占实测。
- 切歌命令：`loadfile <path> replace`，15 次全部 `error: success`。

## 代码固化（E0.2 产出）

- `src/main/mpv/MpvController.ts`：
  - 新增 `MpvAudioOutputOptions`（`ao` / `exclusive` / `device` / `format` / `samplerate`），启动时透传 `--ao`、`--audio-exclusive=yes`、`--audio-device`、`--audio-format`、`--audio-samplerate`。
  - 新增 `setAudioFilter(graph | null)`：传 `null` 清空 `af` 实现真旁路；传 lavfi 图启用 EQ。
  - 新增 `getAudioParams()`：读取 `audio-params` 供重采样诊断。
- `scripts/mpv-e02-spike.cjs`：可复跑实测脚本（WASAPI 探测、真旁路、EQ 开关、切歌延迟统计、高规格 PCM 无重采样）。
- `tests/unit/mpvController.test.ts`：+2 单测覆盖输出参数透传与 `af` 设置/清空。

## 门禁与后续

- 验证：`type-check` ✓、`eslint`（新增/改动文件）✓、全量 **783 passed / 56 文件** ✓。
- **E0 门禁判定**：真旁路与切歌延迟达标，继续 **E0.3 频谱支路**；WASAPI 独占列为「有声卡环境复测项」，E2 设置页须提供设备不可用时的明确提示与回退开关，且独占开启时强制禁用跨淡出。
