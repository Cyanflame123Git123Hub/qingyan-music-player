# 第三方组件与许可声明（随包二进制）

本应用分发以下未修改的第三方可执行文件（随安装包放在 `resources/` 下）：

| 组件 | 版本 | 用途 | 许可 | 随包路径 | 源码获取 |
|---|---|---|---|---|---|
| mpv | v0.42.0-269-gafd386480（shinchiro Windows 构建） | 音频解码与输出（播放核心）＋ 频谱支路 PCM 解码 | GPL-2.0-or-later | `resources/mpv/mpv.exe` | https://github.com/shinchiro/mpv-winbuild-cmake （上游 https://github.com/mpv-player/mpv ） |
| FFmpeg | 随 mpv 构建静态链接 | 解码 / 重采样 / 裸 PCM 输出（经 mpv 调用，不单独分发） | GPL-2.0-or-later（随 mpv 构建） | 无独立文件（编译进 `resources/mpv/mpv.exe`） | https://ffmpeg.org/download.html |
| d3dcompiler_43.dll | 随 mpv 构建分发 | 旧版 Windows D3D 着色器编译 | Microsoft DirectX 可再分发组件 | `resources/mpv/d3dcompiler_43.dll` | — |

## 合规说明

- mpv 以独立进程方式调用（`child_process.spawn`），未修改其二进制。
- FFmpeg 未单独随包：2.5.10 起实时频谱支路复用 mpv 编码模式（`--of=s16le`）输出 PCM，此前的 `resources/ffmpeg/ffmpeg.exe`（4.1.0，61.5MB）已移除。
- GPL/LGPL 许可全文随包放在 `resources/licenses/`：`GPL-2.0.TXT`、`GPL-3.0.TXT`、`LGPL-2.1.TXT`。
- 如发行方后续替换为 LGPL 构建的 FFmpeg 或 libmpv，请同步更新上表与 `licenses/` 文本。
- macOS / Linux 发行时须替换为对应平台构建，并在本文件补充实际版本与来源。
