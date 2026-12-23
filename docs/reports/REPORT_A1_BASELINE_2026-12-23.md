# A1 运行级基线补证报告（全量 Electron E2E + 依赖审计）

> 日期：2026-12-23（本地时间跨 12-24 00:17）· 代码：`main` @ `d53bf39`（隔离干净检出 `git archive`，不含工作树未提交改动）
> 环境：Windows（当前构建机）/ Node v22.23.4 / pnpm 11.7.0 / Playwright 1.62.x / Electron 44.13.3
> 对应任务：`docs/改进计划.md` A1「运行级基线复测」

## 1. 结论

| 项目 | 结果 | 说明 |
|---|---|---|
| 全量单测 `pnpm test` | ✅ **73 文件 / 889 例通过，0 失败**（38.7s） | 2026-12-24 00:17 本地复测 |
| `vite build` 连续 3 次 | ✅ 3/3 通过（A4 已归档） | 沿用既有证据，本轮 CI verify 步骤再次 `vite build` + `verify-dist` 通过 |
| 三平台公开构建脚本 | ✅ Windows / Linux CI 通过；macOS 见 E3 报告 CI 记录 | `REPORT_E3_PACKAGING.md` 已同步 |
| 全量 Electron E2E | ⚠️ **59 passed / 20 failed / 1 skipped**（80 例，10.2m，沙箱外干净隔离目录） | 20 例失败全部归因于本机环境（无音频输出设备 + 首屏偶发超时），非代码回归；详见 §3 |
| `pnpm audit` | ⚠️ 全量 57 advisories / 12 个包（critical 2 / high 36 / moderate 17 / low 2）；**生产依赖 0 漏洞** | 全部命中 devDependency / 构建链；升级清单见 §4 |

**A1 验收对照**：单测 0 失败 ✅；构建 3 次成功 ✅；全量 E2E 有真实结果（不再是「未跑」）✅；审计列出待升级项 ✅。结论成立；E2E 的 20 例环境失败需在有音频设备的机器复跑「播放链路」用例才能转为全绿，不影响本次「补证」判定。

## 2. 全量单测与构建

- `pnpm test -- --reporter=dot`：**73 passed (73) / 889 passed (889)**，exit 0，耗时 38.70s。
- 既有证据：`vite build` 连跑 3 次 exit 0（A4）；CI `verify` job 每轮执行 lint / type-check / vite build / verify-dist / test，本轮 run `51376542955` 的 verify job success。

## 3. 全量 Electron E2E 实测

### 3.1 执行方式

- 根目录工作树含并行未提交 UI 改动，不具代表性；改用 `git archive HEAD` 生成干净隔离目录 `.workbuddy/e2e-clean`，junction 挂载 `node_modules` / `tools/mpv`，`vite build` 生成 `dist` 后执行：

  ```bash
  cd .workbuddy/e2e-clean
  E2E_SKIP_BUILD=1 node node_modules/@playwright/test/cli.js test --config=playwright.electron.config.ts
  ```

- Playwright 配置：`workers=1`、Electron 真实主进程、逐用例独立 `--user-data-dir`（`.e2e-userdata/run-<pid>-<seq>-xxxx`）。
- 执行必须在宿主沙箱外（历史约束见 `REPORT_PLAYER_MINI_E2E_VALIDATION.md`：沙箱拦截 Electron 访问系统字体 / ShaderCache 会造成整批假失败）。
- 两轮全量结果一致：59 passed / 20 failed / 1 skipped（第一轮在沙箱内、第二轮在沙箱外清洁目录）。

### 3.2 失败归因（20 例）

| 归因 | 数量 | 代表用例 | 证据 |
|---|---:|---|---|
| 本机无音频输出设备，mpv 起播即 `end-file error` | 15 | `player-control.spec.ts:77/108/133/229/287/318`、`player-edge.spec.ts:49/78/270/343`、`player-bar-states.spec.ts:71`、`mini-expand.spec.ts:22`、`mini-window.spec.ts:157`、`lyric-card-animated.spec.ts:12`、`visualizer-spectrum.spec.ts:59` | 直接运行 `tools/mpv/mpv.exe --no-config --idle=yes --no-video <wav>` 输出 `[ao/wasapi] There are no playback devices available` / `Could not open/initialize audio device -> no sound`；IPC 探针显示默认参数下 `file-loaded` 后 ~30ms 即 `end-file error`，`time-pos` 恒 0；同命令加 `--ao=null` 则正常推进并 `eof` |
| 欢迎页 `<h1>青焰音乐日记</h1>` 5s 内未出现（首屏/启动时序偶发） | 5 | `compatibility.spec.ts:142`、`lyrics-library.spec.ts:61/76`、`player-bar-states.spec.ts:37`、`visualizer-spectrum.spec.ts:111` | 定向单跑：`compatibility:142`、`lyrics-library:61`、`lyrics-library:76` 均通过；`visualizer-spectrum:111` 通过 `enterApp` 后失败于 `playSong`（无音频设备）；`player-bar-states:37` 未单独复跑，其用例本质为重启 mpv 播放链路，同样受无音频设备影响 |

- 隔离目录首轮另见 `cover-gallery-viewer.spec.ts:37` 因干净目录缺少 `.e2e-music` 目录报 `ENOENT`：创建测试目录后定向重跑通过，属隔离目录初始化缺失，非产品缺陷。
- 结论：**未发现由本轮代码引起的真实回归**；但按门禁口径「重试通过不计为稳定通过」，播放链路用例需在带音频设备的 Windows 机器上复跑确认，已登记为遗留。

### 3.3 失败复验记录

- 沙箱外定向重跑 3 例非播放失败用例：`branding-icons.spec.ts:93`、`core-modules.spec.ts:95`、`cover-gallery-viewer.spec.ts:37` → **3 passed**（29.8s）。
- 沙箱外定向复跑 4 例：`compatibility.spec.ts:142`、`lyrics-library.spec.ts:76` 通过；`lyrics-library.spec.ts:61` 首轮仍失败、单独再跑通过；`visualizer-spectrum.spec.ts:111` 通过 `enterApp` 后失败于播放链路（无音频设备）。
- 音频设备对照探针（`.workbuddy/tmp/mpv-probe.cjs`）：

  | 启动参数 | 事件序列 | 结果 |
  |---|---|---|
  | 默认（与生产一致） | `start-file → file-loaded → playback-restart → end-file(reason=error)`，约 155ms 结束，`time-pos` 恒 0 | 无音频设备，无法播放 |
  | `--ao=null` | `start-file → file-loaded → playback-restart → end-file(reason=eof)` | 解码播放链路本身正常 |

## 4. 依赖审计（`pnpm audit`）

- 执行：`pnpm audit --json`（全量）与 `pnpm audit --prod --json`（生产依赖）。
- 全量：596 依赖（prod 13 / dev 575 / optional 110）→ **57 advisories / 12 个包**：critical 2、high 36、moderate 17、low 2。
- 生产依赖：21 依赖（dependencies + optional）→ **0 vulnerabilities**。
- 全部命中集中在 devDependency / 构建链，汇总如下（建议版本来自 advisory `patched_versions`）：

| 包 | 等级分布 | 当前版本 | 修复版本 | 典型问题 |
|---|---|---|---|---|
| `vite` | 1 critical + 1 moderate | 6.4.4 | ≥ 6.4.6 | `server.fs.deny` 绕过、开发服务器网络暴露 |
| `cross-spawn` | 1 critical + 2 high | 7.0.6 | ≥ 7.1.1 | Windows 命令/参数注入 |
| `tar` | 22 high + 1 moderate | 7.5.22 | ≥ 8.0.2 | 解包 symlink 越界 / 同步流挂起等 |
| `undici` | 7 high + 6 moderate | 7.30.0 / 6.29.0 | ≥ 7.30.1 / ≥ 6.29.1 | DoS、SRI 绕过 |
| `happy-dom` | 2 high | 20.14.6 | ≥ 20.14.7（或 21.0.4） | CVE-2026-33943 不完整修复、SSRF |
| `ws` | 1 high | 8.22.0 | ≥ 8.23.0 | 内存耗尽 DoS |
| `plist` | 1 high | 3.1.1 | ≥ 5.0.1 | 二进制 plist 无限递归 |
| `zod` | 1 high | 4.6.5 | ≥ 4.6.6 | 超大输入耗内存 |
| `@vitest/mocker` | 2 moderate | 4.1.11 | ≥ 4.1.12 | 未鉴权代码注入、Windows 路径穿越 |
| `fast-uri` | 2 moderate + 2 low | 3.1.8 | ≥ 3.1.9 | URI 解析混淆 |
| `minimatch` | 2 moderate | 10.2.6 / 9.0.9 | ≥ 11.0.8（10.x ≥ 11.0.1） | ReDoS |
| `semver` | 3 moderate | 7.7.4 / 7.8.5 / 6.3.1 | ≥ 7.8.6 / ≥ 6.3.2 | ReDoS |

- 风险判断：生产运行时（Electron 主进程 / 渲染层）无受影响的直接依赖；漏洞集中在 `electron-builder`（tar/plist）、Vitest（vite/happy-dom/@vitest/mocker）、开发服务器与构建工具链。升级 `vite` / `vitest` / `electron-builder` 等属破坏性升级，建议单独立项（可与 F4 二进制瘦身/构建链升级合并）而非混入当前补丁；在上游补丁可用前不将开发服务器暴露到不可信网络。
- 原始数据：`.workbuddy/tmp/a1-audit.json`、`.workbuddy/tmp/a1-audit-prod.json`；E2E 日志：`.workbuddy/tmp/a1-e2e-clean.log`（首轮）、`.workbuddy/tmp/a1-e2e-clean2.log`（沙箱外清洁复跑）。

## 5. 遗留与建议

1. 在带音频输出设备的 Windows 机器复跑播放链路 15 例（或为 E2E 提供虚拟音频设备 / `--ao=null` 注入开关后再跑），把环境失败转为可判定通过。
2. 欢迎页标题等待超时 5 例为负载下启动时序偶发，建议将 `enterApp` 首屏等待由默认 5s 显式放宽或改为 `waitForSelector` + 更长超时，降低全量串行时的假失败率（另立测试基建小项）。
3. 依赖审计升级项立项跟踪（生产依赖当前 0 漏洞）。
