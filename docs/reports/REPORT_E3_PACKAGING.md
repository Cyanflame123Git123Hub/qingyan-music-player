# E3 打包与随包运行时验收报告（Windows dir 构建 + 正式 NSIS 安装包 + 三平台 CI 实测）

> 日期：2026-12-23（初版 dir 构建实测；同日补记正式 NSIS 安装包体积与发布验收、三平台 CI 实机打包验收）
> 初版产物：`build-latest/win-unpacked`（未签名，验证用）；正式包：`qingyan-music-player-setup-2.5.1.exe`（GitHub Release v2.5.1）；三平台 CI 产物：v2.5.4（`setup-2.5.4.exe` / `setup-2.5.4.AppImage` / `setup-2.5.4.dmg`）

## 结论

- Windows `win-unpacked` 构建通过：`resources/mpv`、`resources/ffmpeg`、`resources/licenses` 均真实落盘并被构建脚本自动验收。
- 随包二进制可执行：Windows `mpv v0.42.0-269-gafd386480`、`ffmpeg N-92722-gf22fcd4483`；Linux `mpv v0.42.0`、ffmpeg 平台二进制随包。
- **正式 NSIS 安装包**已构建并随 v2.5.1 发布：`qingyan-music-player-setup-2.5.1.exe` **182,642,597 字节（182.6 MB）**，GitHub Release run `51191375050`（verify → build → publish）成功，`latest.yml` 的 sha512 / size 与资产一致。
- **三平台 CI 实测（2026-12-23，公开 `build:win|mac|linux -- --arch=...` 脚本，经 `verify-runtime.cjs` + `verify-asar.cjs` 验收）**：Windows x64、Linux x64、macOS arm64 均出包成功（详见 §「三平台 CI 实测」）；Linux 使用自包含 `mpv-v0.42.0-anylinux-x86_64.AppImage` 作为 `tools/mpv/mpv`，macOS 使用官方 `mpv-v0.42.0-macos-15-arm.zip` 内 `mpv.app` 整包暂存（含 Frameworks）。**遗留**：macOS 修复后的产物上传复跑（run `51376542955`）因 GitHub macOS runner 排队 15 分钟后被系统取消（cancelled），尚未拿到修复后 job 的 DMG 字节数与 artifact 上传记录；构建与随包验收日志以 run `51373219944` job `158724360887` 为准（构建/验收全绿，仅末尾汇总步骤因 BSD `find -printf` 报错，该步骤已在 `ac8e31d` 改为 POSIX 循环）。
- 全量单测：E3 交付时 **67 文件 / 825 例通过**（新增 15 例：运行时二进制解析/暂存 12 + 双引擎契约 3）；2026-12-23 22:54 复测 **73 文件 / 884 例通过**；2026-12-24 00:17 复测 **73 文件 / 889 例通过**（含 A3 构建目标解析回归 10 例与 mpv.app 整包暂存/宿主架构用例）。
- 跨平台公开构建脚本的平台判定缺陷（A3 / AUD-018）已修复（`scripts/lib/build-target.cjs`，`--target=mac|linux` 现切到对应平台），并已由 CI 三平台实机打包验收通过。

## 三平台 CI 实测（2026-12-23，v2.5.4）

CI 验证记录：Windows / Linux 以 run `51376542955`（`main @ ac8e31d`）attempt 2 的 build job 为准；macOS 在 run `51373219944`（`main @ d53bf39`）job `158724360887` 的构建与全部验收通过，该 run 后续因汇总步骤失败未上传 artifact；修正汇总步骤后的 run `51376542955` 的 macOS job 两次排队 15 分钟后被 GitHub 取消（`cancelled`，macOS runner 不可用），故 macOS 修复后 job 的产物字节数/上传记录待 runner 恢复后补跑。构建命令统一为 `pnpm build:<target> -- --arch=<arch>`（`CSC_IDENTITY_AUTO_DISCOVERY=false`，不再 `QY_SKIP_RUNTIME=1`）：

| 平台 | 目标 / 架构 | 随包运行时实测 | 产物与体积 | 产物校验 | 结果 |
|---|---|---|---|---|---|
| Windows | `win` / `x64` | `resources/mpv` 117.6 MB（含 `d3dcompiler_43.dll`）+ `resources/ffmpeg` 61.5 MB + licenses | `qingyan-music-player-setup-2.5.4.exe` **183,102,915 字节（183.1 MB）**（+ blockmap 176,454 字节） | `verify-runtime`: mpv 117.6 MB ≥ 20 MB、ffmpeg 61.5 MB ≥ 10 MB、licenses 齐全；`verify-asar` 通过；artifact 上传成功 | ✅ |
| Linux | `linux` / `x64` | `resources/mpv` 30.2 MB（自包含 AppImage，`mpv v0.42.0`）+ `resources/ffmpeg` 65.0 MB | `qingyan-music-player-setup-2.5.4.AppImage` **184,259,729 字节（184.3 MB）** | `verify-runtime`: mpv 30.2 MB、ffmpeg 65.0 MB、licenses 齐全；`verify-asar` 通过；artifact 上传成功 | ✅ |
| macOS | `mac` / `arm64` | `resources/mpv/mpv.app` 整包 **110.0 MB**（主程序 + Frameworks）+ `resources/ffmpeg` 35.1 MB | `qingyan-music-player-setup-2.5.4.dmg` 构建成功；字节数待 runner 恢复后复跑补记 | `verify-runtime`: mpv.app 整包 110.0 MB ≥ 20 MB、ffmpeg 35.1 MB、licenses 齐全；`verify-asar` 通过（asar 位于 `青焰音乐日记.app/Contents/Resources/app.asar`） | ✅ 构建/验收通过；⚠️ 产物上传达标遇 runner 排队取消，待复跑 |

- 三平台构建均完成 `verify-dist` → `verify-version` → `verify-asar` → `verify-runtime` 全链路（macOS 为 run `51373219944` 日志）；`app.asar` 约 28.6 MB（Windows 28,646,441 / Linux 28,644,687 / macOS 28,644,048 字节），`dist/electron/index.cjs` 349,655 字节、`preload.cjs` 7,174 字节。
- 修复记录（CI 首次三平台运行暴露）：
  1. macOS：官方 mpv 为 `mpv.app`（主程序仅 5.3 MB，动态库在 `Contents/Frameworks`），只复制主程序会导致 `verify-runtime` 体积校验（≥ 20 MB）失败且无法运行 → `stageRuntimeBinaries` 对 `mpv.app` 整包复制并递归统计体积，`resolveMpvBinary` 增加 darwin 候选 `tools/mpv/mpv.app/Contents/MacOS/mpv` 与 `resources/mpv/mpv.app/Contents/MacOS/mpv`，`verify-runtime` 按整包目录 ≥ 20 MB 校验。
  2. Linux：AppImage `--appimage-extract` 在无 FUSE 的 runner 上不可用 → 改为直接下载 pkgforge 自包含 `anylinux-x86_64` AppImage 作为 `tools/mpv/mpv`（内含动态库），CI 先 `--version` 探测再打包。
  3. macOS runner 的 BSD `find` 不支持 `-printf`，产物汇总步骤改为 POSIX 循环（`wc -c` + `sort`），避免构建验收全绿却在汇总步骤失败。
  4. `verify-asar.cjs` / `verify-runtime.cjs` 改为共用 `scripts/lib/locate-resources.cjs`，自动定位 `win-unpacked/resources`、`linux-unpacked/resources` 及 macOS `*.app/Contents/Resources`。
  5. `scripts/lib/runtime-binaries.cjs` 的 `arch` 缺省由写死 `x64` 改为 `process.arch`，保证 macOS arm64 取 `@ffmpeg-installer/darwin-arm64`。

## 打包结构与增量

| 项目 | 数值 |
|---|---|
| 基线 `win-unpacked`（2026-12-22 构建，无随包二进制） | 398 MB |
| 本次 `win-unpacked`（含 mpv / ffmpeg / licenses） | 582 MB |
| 未压缩增量 | **+184 MB**（mpv.exe 117.6 MB + ffmpeg.exe 61.5 MB + d3dcompiler_43.dll 4.3 MB + licenses 0.2 MB） |
| 压缩安装包（正式 NSIS 实测） | **182.6 MB = 182,642,597 字节**（`qingyan-music-player-setup-2.5.1.exe`）；基线 Setup 2.5.0 约 110 MB → **压缩增量约 +73 MB**（落在 +70~90 MB 估算区间）；v2.5.4 CI 产物 183,102,915 字节 |
| Linux AppImage（CI 实测） | 184,259,729 字节（184.3 MB），含自包含 mpv AppImage 30.2 MB + ffmpeg 65.0 MB |
| macOS DMG（CI 实测） | macOS arm64，含 mpv.app 整包 110.0 MB + ffmpeg 35.1 MB；`setup-2.5.4.dmg` 已生成，字节数待 runner 恢复后复跑补记 |
| `app.asar` | 约 28.6 MB（未受二进制影响，二进制走 `extraResources` 不进 asar） |

## 改动清单

| 模块 | 改动 |
|---|---|
| `src/main/mpv/MpvController.ts` | `resolveMpvBinary` 支持三平台文件名（win `mpv.exe` / mac·linux `mpv`）与依赖注入（单测可验）；darwin 优先解析 `mpv.app/Contents/MacOS/mpv` |
| `src/main/mpv/SpectrumBridge.ts` | 新增 `resolveFfmpegBinary`：显式 > `FFMPEG_BINARY` > `tools/ffmpeg` > `resources/ffmpeg` > 开发态 `node_modules/@ffmpeg-installer` > PATH |
| `scripts/lib/runtime-binaries.cjs` | 定位并暂存 mpv（Windows 附 `d3dcompiler_43.dll`；macOS `mpv.app` 整包）与 `@ffmpeg-installer` 平台二进制（兼容 npm 提升与 pnpm `.pnpm` 布局），缺失时抛出带处置指令的错误 |
| `scripts/lib/build-target.cjs` | 平台/架构/输出形态解析纯函数（A3）：`--platform` > `--target` > `win`，非法/跨平台 portable·dir 直接失败 |
| `scripts/lib/locate-resources.cjs` | 跨平台定位 `resources`（win-unpacked / linux-unpacked / macOS `.app/Contents/Resources`） |
| `scripts/prepare-runtime.cjs` | 独立暂存入口；`electron:build*` 脚本前置调用 |
| `scripts/build-electron.cjs` | 打包前暂存并打印增量；打包后调用 `verify-runtime.cjs` |
| `scripts/verify-runtime.cjs` | 校验 `resources/mpv`（Windows 单文件 MZ 头与 ≥20MB；macOS `mpv.app` 整包体积）、`resources/ffmpeg`（≥10MB）、`resources/licenses/*` |
| `scripts/verify-asar.cjs` | 改用 `locateResourcesDir` 跨平台定位 `app.asar` |
| `package.json` | `@ffmpeg-installer/ffmpeg` 迁入 `dependencies`；新增 `build.extraResources`（`runtime/mpv → mpv`、`runtime/ffmpeg → ffmpeg`、`licenses → licenses`）；`electron:build*` 前置 `prepare-runtime` |
| `.github/workflows/ci.yml` | 新增 build 矩阵（win x64 / linux x64 / mac arm64）：按平台准备 mpv 运行时（Windows shinchiro 20261210；macOS 官方 v0.42.0 `mpv.app`；Linux pkgforge v0.42.0 自包含 AppImage），走公开 `build:*` 脚本并上传安装包产物 |
| `licenses/` | `THIRD_PARTY_NOTICES.md` + `GPL-2.0.TXT` / `GPL-3.0.TXT` / `LGPL-2.1.TXT`，随包复制到 `resources/licenses` |
| `.gitignore` | 忽略 `/runtime/` 暂存目录 |

## 许可合规记录

| 组件 | 版本 | 许可 | 说明 |
|---|---|---|---|
| mpv（Windows，shinchiro 构建） | v0.42.0-269-gafd386480 | GPL-2.0-or-later | 独立进程调用，未修改、未链接；GPL-2.0 全文随包 |
| mpv（macOS，官方 `mpv.app`） | v0.42.0（macos-15-arm，整包含 Frameworks） | GPL-2.0-or-later | 独立进程调用；GPL-2.0 全文随包 |
| mpv（Linux，pkgforge `anylinux-x86_64` AppImage） | v0.42.0 | GPL-2.0-or-later | 自包含 AppImage 直接作为 `resources/mpv`，独立进程调用；GPL-2.0 全文随包 |
| FFmpeg（`@ffmpeg-installer/*` 各平台包） | N-92722-gf22fcd4483（4.1.0 包） | GPL-3.0 | 独立进程调用，仅用于频谱 PCM 解码；GPL-3.0 全文随包 |
| d3dcompiler_43.dll | 随 mpv 构建 | Microsoft 可再分发组件 | 旧版 Windows D3D 着色器编译 |

> 若后续闭源分发，需评估替换为 LGPL 构建的 FFmpeg / libmpv，并同步更新 `licenses/THIRD_PARTY_NOTICES.md`。

## 测试替换（E3 测试部分）

- 旧 `AudioService` 保留为回退引擎，原 `audioService.test.ts` / `audioServiceExtended.test.ts` 继续覆盖旧实现；`tests/setup.ts` 的 Audio/AudioContext stub 保留。
- 新增 `tests/unit/audioServiceContract.test.ts`：从 `IAudioService.ts` 源码提取 30 个成员（22 方法 + 8 只读状态），校验新旧两引擎原型全部实现，防契约漂移。
- 新增 `tests/unit/runtimeBinaries.test.ts`：15 例覆盖解析优先级、三平台文件名、npm/pnpm 二进制定位、暂存复制与缺失报错、macOS `mpv.app` 整包暂存、宿主架构回退。
- 新增 `tests/unit/buildTarget.test.ts`：10 例覆盖平台/架构解析与 electronDist zip 名映射（A3）。

## 待办与后续

- [x] macOS / Linux 实机打包各一次，确认 `verify-runtime.cjs` 与 `SpectrumBridge` 随包解析通过：已由 GitHub Actions macOS arm64 / Ubuntu x64 runner 以公开 `build:*` 脚本完成，`verify-runtime` / `verify-asar` 全绿（Linux v2.5.4 run `51376542955`；macOS v2.5.4 run `51373219944`）；macOS 修复汇总步骤后的产物上传复跑待 runner 队列恢复
- [ ] macOS 修复后 job（run `51376542955`）的 artifact 上传与 DMG 字节数补记：该 job 因 macOS runner 排队 15 分钟被系统取消，需重跑确认（`gh run rerun 51376542955 --failed` 或重新 push）
- [x] 正式 NSIS 安装包构建后补记压缩后体积增量：见上表 182.6 MB / 约 +73 MB（2026-12-23 补记，v2.5.1 正式包）。
- [ ] macOS / Linux 产物 `verify` 之外的运行级冒烟（实际启动 app 播一首音频）未在 CI 覆盖，可在后续 F 主线补充（与 F4 二进制瘦身一并处理）。
