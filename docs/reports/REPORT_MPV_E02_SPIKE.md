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
| WASAPI 共享 `audio-exclusive=no` | 设备可用 | `[ao/wasapi] 48000Hz stereo 2ch float`（HONOR Earbuds A Pro） | ✅ PASS（2026-12-23 复测） |
| WASAPI 独占 `audio-exclusive=yes` | 设备可用且无重采样 | `AUDCLNT_E_UNSUPPORTED_FORMAT (0x88890008)`；s16/s32/float × auto/48kHz/44.1kHz 共 9 组全失败 | ⚠️ **设备侧不支持独占，未验证** |

**复测补充（2026-12-23）**：首次运行时无音频设备；蓝牙耳机 HONOR Earbuds A Pro 连接后复跑，共享模式正常，独占模式对全部合法格式均报 `AUDCLNT_E_UNSUPPORTED_FORMAT`（蓝牙 A2DP 设备常见限制）。因此独占与位深直出仍**不可宣称通过**，须在有线声卡/DAC 环境复跑同一脚本确认。

**E2 设计约束（实测驱动）**：独占不可作为静默强制项；设置页须先探测设备并支持「独占失败自动回退共享 + 明确提示」，同时独占开启时强制禁用跨淡出。此项不阻塞 E0.3 频谱支路（可用 `--ao=null` 独立验证）。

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
- **E0 门禁判定**：真旁路与切歌延迟达标，E0.3 频谱支路已 PASS；WASAPI 独占列为「有线声卡/DAC 环境复测项」，E2 设置页须提供探测失败时的明确提示与回退开关，且独占开启时强制禁用跨淡出。
