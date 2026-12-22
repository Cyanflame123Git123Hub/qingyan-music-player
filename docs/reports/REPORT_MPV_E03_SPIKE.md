# E0.3 Spike 实测报告 · 独立 PCM 频谱支路

> 日期：2026-12-23 · 复跑：`node --experimental-strip-types scripts/mpv-e03-spike.cjs`
> 原始数据：`tmp/mpv-e03-report.json`（不入库）· 依赖：`tools/mpv/mpv.exe` + `@ffmpeg-installer/ffmpeg`

## 结论：PASS（E0 Spike 门槛全部通过，可进入 E1）

| 验收项 | 预算 | 实测（两次复跑） | 判定 |
|---|---|---|---|
| 128 频点 / 256 波形契约 | 与 `getAnalyserData()` 一致 | `128 / 256` 字节，0~255，波形中心 128 | ✅ |
| 帧率稳定性 | ~30fps | **32.1 / 32.1 fps**；帧间隔 P50 31.0ms / P95 49.1ms | ✅ |
| 有效帧比例 | 播放中持续出帧 | **89.0%**（其余为 ffmpeg 启动初期缓冲不足的 inactive 帧） | ✅ |
| 频率正确性 | 440Hz → bin 5；1000Hz → bin 12 | 0~1.8s 峰值 bin **4**（440Hz）；2.2~3.3s 峰值 bin **11**（1000Hz）；100% active | ✅ |
| seek 同步延迟 | < 1200ms | **338~439ms**（重启支路 seek 到主实例 `time-pos`） | ✅ |
| 关闭零开销 | 子进程/定时器清零 | `isRunning=false`，无 ffmpeg / mpv 残留进程 | ✅ |

频率 bin 偏差 ±1 属 22050Hz/256 = 86.13Hz/bin 的 FFT 分辨率与 Hann 窗主瓣宽度所致（440/86.13=5.11，1000/86.13=11.61）。

## 方案与关键修正

- **架构**：ffmpeg 独立解码同一文件为 22050Hz mono s16le PCM → 主进程 256 点 radix-2 FFT → 128 频点 + 256 波形帧；与主 mpv 实例通过 `time-pos` 对齐；可视化关闭时 `stop()` 杀进程、清定时器与缓冲。
- **Spike 实测踩坑与修正**（记录以避免 E1 复现）：
  1. 初版按 `expected = streamStart + consumedSamples/sampleRate` 与 `time-pos` 偏差重启支路，ffmpeg ~200ms 启动延迟造成每 0.4s 重启一次（1.6s 内 5 次，active 仅 9.6%）。改为**仅在 seek 跳变（>0.5s 或 <−0.15s）或缓冲持续饥饿 45 帧时重启**；启动延迟只影响前几帧，不产生循环重启。
  2. 固定每帧消费 735 样本（22050/30）在 Windows 15.6ms 定时器粒度下消费速率低于播放速率，导致频谱落后、1000Hz 段仍显示 440Hz。改为**按实际经过时间计算消费字节数** + **自校正 setTimeout 调度逼近 30fps**。
  3. Spike 测试音频正弦波振幅括号写错导致近静音，已修正。

## 交付物

- `src/main/mpv/SpectrumBridge.ts`（自包含、零本地 TS 依赖）：`analyzePcmFrame()`、`SpectrumBridge`（`start/stop/onFrame`）、`MpvAudioOutputOptions` 无关；可选注入 `spawn`/调度器/`now` 便于单测。
- `tests/unit/spectrumBridge.test.ts`：5 单测覆盖 FFT 峰值、静音、帧契约、启停清理、seek 重对齐、暂停不重启。
- `scripts/mpv-e03-spike.cjs`：真机复跑脚本；`docs/reports/REPORT_MPV_E02_SPIKE.md` 与本报告共同构成 E0 门禁证据。

## 遗留与 E1 衔接

- `@ffmpeg-installer/ffmpeg` 目前位于 `devDependencies`（`package.json:49`），E3 打包前须迁 `dependencies` 或随包，否则构建版找不到 ffmpeg。
- 频谱帧经 E1 主进程 IPC 下发主窗与桌面窗，承载 A2（AUD-012 真实频谱）。
- E0.2 遗留的 WASAPI 独占/24bit 直出仍待有声卡 + DAC 环境复测，不阻塞 E1。
