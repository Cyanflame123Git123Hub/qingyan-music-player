# E3 打包与随包运行时验收报告（Windows dir 构建实测）

> 日期：2026-12-23 · 构建命令：`node scripts/build-electron.cjs --target=dir`
> 产物：`build-latest/win-unpacked`（未签名，验证用）

## 结论

- Windows `win-unpacked` 构建通过：`resources/mpv`、`resources/ffmpeg`、`resources/licenses` 均真实落盘并被构建脚本自动验收。
- 随包二进制可执行：`mpv v0.42.0-269-gafd386480`、`ffmpeg N-92722-gf22fcd4483`。
- 全量单测 **67 文件 / 825 例通过**（新增 15 例：运行时二进制解析/暂存 12 + 双引擎契约 3）。
- macOS / Linux：已实现同源的文件名规则、暂存逻辑与路径解析（单测覆盖），**未在本机实机打包验证**；需在对应平台机各跑一次 `pnpm build:mac` / `pnpm build:linux` 并核对 `verify-runtime.cjs` 输出。

## 打包结构与增量

| 项目 | 数值 |
|---|---|
| 基线 `win-unpacked`（2026-12-22 构建，无随包二进制） | 398 MB |
| 本次 `win-unpacked`（含 mpv / ffmpeg / licenses） | 582 MB |
| 未压缩增量 | **+184 MB**（mpv.exe 117.6 MB + ffmpeg.exe 61.5 MB + d3dcompiler_43.dll 4.3 MB + licenses 0.2 MB） |
| 压缩安装包估算 | 基线 Setup 2.5.0 为 110 MB，新增二进制预计 +70~90 MB（NSIS 压缩后，待正式安装包构建复核） |
| `app.asar` | 27 MB（未受二进制影响，二进制走 `extraResources` 不进 asar） |

## 改动清单

| 模块 | 改动 |
|---|---|
| `src/main/mpv/MpvController.ts` | `resolveMpvBinary` 支持三平台文件名（win `mpv.exe` / mac·linux `mpv`）与依赖注入（单测可验） |
| `src/main/mpv/SpectrumBridge.ts` | 新增 `resolveFfmpegBinary`：显式 > `FFMPEG_BINARY` > `tools/ffmpeg` > `resources/ffmpeg` > 开发态 `node_modules/@ffmpeg-installer` > PATH |
| `scripts/lib/runtime-binaries.cjs` | 定位并暂存 mpv（Windows 附 `d3dcompiler_43.dll`）与 `@ffmpeg-installer` 平台二进制（兼容 npm 提升与 pnpm `.pnpm` 布局），缺失时抛出带处置指令的错误 |
| `scripts/prepare-runtime.cjs` | 独立暂存入口；`electron:build*` 脚本前置调用 |
| `scripts/build-electron.cjs` | 打包前暂存并打印增量；打包后调用 `verify-runtime.cjs` |
| `scripts/verify-runtime.cjs` | 校验 `resources/mpv`（含 MZ 头与 ≥20MB）、`resources/ffmpeg`（≥10MB）、`resources/licenses/*` |
| `package.json` | `@ffmpeg-installer/ffmpeg` 迁入 `dependencies`；新增 `build.extraResources`（`runtime/mpv → mpv`、`runtime/ffmpeg → ffmpeg`、`licenses → licenses`）；`electron:build*` 前置 `prepare-runtime` |
| `licenses/` | `THIRD_PARTY_NOTICES.md` + `GPL-2.0.TXT` / `GPL-3.0.TXT` / `LGPL-2.1.TXT`，随包复制到 `resources/licenses` |
| `.gitignore` | 忽略 `/runtime/` 暂存目录 |

## 许可合规记录

| 组件 | 版本 | 许可 | 说明 |
|---|---|---|---|
| mpv（shinchiro 构建） | v0.42.0-269-gafd386480 | GPL-2.0-or-later | 独立进程调用，未修改、未链接；GPL-2.0 全文随包 |
| FFmpeg（@ffmpeg-installer/win32-x64） | N-92722-gf22fcd4483（4.1.0 包） | GPL-3.0 | 独立进程调用，仅用于频谱 PCM 解码；GPL-3.0 全文随包 |
| d3dcompiler_43.dll | 随 mpv 构建 | Microsoft 可再分发组件 | 旧版 Windows D3D 着色器编译 |

> 若后续闭源分发，需评估替换为 LGPL 构建的 FFmpeg / libmpv，并同步更新 `licenses/THIRD_PARTY_NOTICES.md`。

## 测试替换（E3 测试部分）

- 旧 `AudioService` 保留为回退引擎，原 `audioService.test.ts` / `audioServiceExtended.test.ts` 继续覆盖旧实现；`tests/setup.ts` 的 Audio/AudioContext stub 保留。
- 新增 `tests/unit/audioServiceContract.test.ts`：从 `IAudioService.ts` 源码提取 30 个成员（22 方法 + 8 只读状态），校验新旧两引擎原型全部实现，防契约漂移。
- 新增 `tests/unit/runtimeBinaries.test.ts`：12 例覆盖解析优先级、三平台文件名、npm/pnpm 二进制定位、暂存复制与缺失报错。

## 待办（未在本机完成）

- macOS / Linux 实机打包各一次，确认 `verify-runtime.cjs` 与 `SpectrumBridge` 随包解析通过。
- 正式 NSIS 安装包构建后补记压缩后体积增量。
