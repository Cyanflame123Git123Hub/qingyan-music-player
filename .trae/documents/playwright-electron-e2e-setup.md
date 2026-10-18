# 单独搭建 Electron 级 Playwright E2E 测试环境

## Context（背景与目标）

上一轮「播放器全链路审计与性能专项」遗留一项未完成：Playwright E2E 覆盖迷你播放器同步不可行。原因是现有
[playwright.config.ts](file:///e:/music%20player/electron-v2/playwright.config.ts) 是**浏览器页面**形态
（`testDir: './tests/e2e'` 目录根本不存在、`webServer: npm run dev`、`devices['Desktop Chrome']`），
而迷你窗口由 Electron 主进程 IPC 驱动，浏览器页面测不到。

本轮目标：搭建一套**独立**的 Electron 级 E2E 环境，用 `@playwright/test` 的 `_electron` 启动真实主进程，
断言面为「窗口 / IPC / 状态广播」，**不依赖真实音频设备**（本地与 CI 均无稳定声卡）。
约束：零新增依赖（`@playwright/test` 1.62、`electron` 44 已在 devDependencies）、不改生产代码、不改 CI。

## 已核实的关键事实（勿重复排查）

- 产物：主进程 `dist/electron/index.cjs`、preload `dist/electron/preload.cjs`、渲染层 `dist/src/renderer/{index.html,mini.html}`；
  [vite.config.ts](file:///e:/music%20player/electron-v2/vite.config.ts) 的 `base: './'` 明确支持 `file://` 加载。
- [runtime.ts](file:///e:/music%20player/electron-v2/src/main/runtime.ts#L30-L54)：`isDev() = NODE_ENV==='development' || !app.isPackaged`。
  E2E 下 app 未打包 → `isDev()` 恒为 true → 页面地址取 `${VITE_DEV_SERVER_URL || http://localhost:5173}/src/renderer/<file>`。
  **因此把 `VITE_DEV_SERVER_URL` 指向 dist 根目录的 file:// URL，即可让主/迷你窗口直接以 file:// 加载构建产物，
  与生产一致，且无需改动任何生产代码、无需起 dev server。**
- Playwright `_electron.launch` 的 `env` 是**整体替换**子进程环境（`playwright-core` coreBundle.js:43989
  `options.env ? envArrayToObject(options.env) : process.env`），必须自行复制 `process.env`。
- [ipc.ts](file:///e:/music%20player/electron-v2/src/main/ipc.ts#L24-L33) 的 `isTrustedSender` 接受 `file://` 与 localhost → E2E 页面是可信 sender。
- [index.ts](file:///e:/music%20player/electron-v2/src/main/index.ts#L75) 持有**单实例锁** → 并行多实例会互相抢锁启动即退出 ⇒ E2E 必须 `workers: 1`、`fullyParallel: false`。
- IPC 面（[preload/index.ts](file:///e:/music%20player/electron-v2/src/preload/index.ts)）：`toggleMiniWindow / setMiniWindowExpanded / getMiniWindowPosition / saveMiniWindowPosition / sendToMiniWindow('audio-state:update') / onAudioStateUpdate / sendAudioControl / onAudioControl`。
  主进程白名单：广播通道仅 `audio-state:update`，控制动作仅 `play-pause|prev|next|seek|volume|mute`。
- 迷你窗口几何（[windows.ts](file:///e:/music%20player/electron-v2/src/main/windows.ts#L94-L173)）：宽 360、收起 96、展开 150；
  移动被 `attachMiniPositionClamp` 夹紧到就近显示器工作区。
- [vitest.config.ts](file:///e:/music%20player/electron-v2/vitest.config.ts#L35-L38) 已 `exclude: ['tests/e2e/**']` → `pnpm test` 不会误跑 Playwright 用例。
- [tsconfig.json](file:///e:/music%20player/electron-v2/tsconfig.json#L33) `include: ["src","tests",...]` → `tests/e2e` 会进 `pnpm type-check`，且 `strict` + `noUnusedLocals/Parameters`，E2E 代码必须类型干净。
- E2E 下 `isDev()` 为真还会让主进程自动 `openDevTools()`（windows.ts:67-69），需在基座里统一关闭，避免干扰窗口枚举。

## 实施方案

### 1. 新增 `playwright.electron.config.ts`（独立配置，与浏览器配置互不干扰）
`testDir: './tests/e2e/electron'`、`globalSetup: './tests/e2e/electron/global-setup.ts'`、
`workers: 1`、`fullyParallel: false`（单实例锁）、`reporter: [list, html(open:'never')]`、
`timeout 60s / expect 10s`、`trace: 'retain-on-failure'`、**不配 webServer**。

### 2. 新增 `tests/e2e/electron/global-setup.ts`
`execSync('pnpm exec vite build', { cwd: ROOT })` 产出最新 dist → `existsSync` 校验 `dist/electron/index.cjs`；
支持 `E2E_SKIP_BUILD=1` 跳过构建（本地快速迭代）。

### 3. 新增 `tests/e2e/electron/fixtures/electronApp.ts`（测试基座）
- 导出 `PROJECT_ROOT`（由 `import.meta.url` 上溯三层）、`MAIN_PAGE_MARKER='index.html'`、`MINI_PAGE_MARKER='mini.html'`。
- `launchElectronApp()`：`electron.launch({ args: ['.'], cwd: PROJECT_ROOT, env })`；`env` 复制 `process.env`（过滤 undefined，因 Playwright 类型为 `{[k:string]: string}` 且语义是整体替换）后注入
  `VITE_DEV_SERVER_URL = pathToFileURL(join(PROJECT_ROOT,'dist')).href`。
- `waitForWindow(app, marker)`：先复用已存在窗口，否则 `waitForEvent('window', { predicate })`，再等 `domcontentloaded`。
- `closeDevTools(app)`：`app.evaluate` 关闭所有窗口 DevTools（未打包时 dev 分支会自动打开）。
- `readWindowInfo(app, marker)` → `{ url, title, bounds, visible, alwaysOnTop }`。
- `moveWindowAndReadClamp(app, marker, {x,y})`：`setPosition` 到越界坐标 → 等 `move` 事件落地 → 读回位置 + `screen.getDisplayNearestPoint(...).workArea`（夹紧断言用）。
- `declare global { interface Window { __e2eAudioStates?; __e2eControls? } }`：供 `page.evaluate` 内记录 IPC 事件。
- fixtures：`electronApp`（launch/close）、`mainPage`（等主窗口 + 关 DevTools）、
  `miniPage`（经 `mainPage.evaluate(() => window.electronAPI.toggleMiniWindow())` 触发主进程创建 + 等窗口 + 等 `window.electronAPI` 就绪）。
  fixtures 惰性求值，故「迷你窗口创建」用例只需 `mainPage` 即可断言创建前状态。

### 4. 首批 smoke 用例（不依赖音频播放）
- `tests/e2e/electron/app-lifecycle.spec.ts`：主窗口可见、标题「青焰音乐日记」、URL 指向 index.html、尺寸 ≥ minWidth 900×600；渲染层挂载完成（`#root` 下有实际子节点）。
- `tests/e2e/electron/mini-window.spec.ts`：创建后加载 mini.html、标题「迷你播放器」、尺寸 360×96、`alwaysOnTop`；
  展开→150 / 收起→96 且底边保持不动；`getMiniWindowPosition()` 返回有限数值、`saveMiniWindowPosition()` 解析为 `true`；越界坐标被夹紧回工作区。
- `tests/e2e/electron/ipc-bridge.spec.ts`：主窗口广播 `audio-state:update` 被迷你窗口 `onAudioStateUpdate` 收到（载荷深比对）；
  迷你窗口 `sendAudioControl('play-pause')` / `('seek', 42.5)` 被主窗口 `onAudioControl` 收到；
  白名单**负向**断言：未知广播通道、未知控制动作均不投递。

### 5. 配置收尾
- [playwright.config.ts](file:///e:/music%20player/electron-v2/playwright.config.ts)：`testDir` 改为 `'./tests/e2e/web'`（避免浏览器配置抓取 Electron 用例；该目录暂空，作为浏览器渲染层用例的预留位）。
- [package.json](file:///e:/music%20player/electron-v2/package.json#L25-L26) scripts：
  `test:e2e` → `playwright test --config=playwright.electron.config.ts`；
  新增 `test:e2e:web` → `playwright test --config=playwright.config.ts`；
  `test:e2e:ui` → `playwright test --config=playwright.electron.config.ts --ui`。
- [.gitignore](file:///e:/music%20player/electron-v2/.gitignore)：追加 `test-results/`、`playwright-report/`、`blob-report/`、`.playwright/`。

### 6. CI：本轮不动（仅说明）
现有 [ci.yml](file:///e:/music%20player/electron-v2/.github/workflows/ci.yml) 只有 verify job。Ubuntu runner 跑 Electron E2E 需 `xvfb-run`，
且透明迷你窗口在 Linux 行为与 Windows 不同，本地无法验证 → 本轮不接 CI，是否接入由用户后续决定。

## 验证方式
1. `pnpm exec playwright test --config=playwright.electron.config.ts`（自动 vite build → 启动真实 Electron → 跑 9 个用例并全绿）。
2. 回归：`pnpm type-check`（覆盖 tests/e2e 类型）、`pnpm test`（370 用例，vitest 已排除 tests/e2e）、`pnpm lint`。
3. 更新 [REPORT_PLAYER_AUDIT_PERF.md](file:///e:/music%20player/electron-v2/docs/reports/REPORT_PLAYER_AUDIT_PERF.md) 第九节遗留项：
   「Electron 级 E2E 未落地」→ 已落地（附用例清单与运行命令；Playwright 浏览器页面配置保留给渲染层用例）。

## 明确不做
- 不新增任何依赖。
- 不改动主进程 / preload / 渲染层任何生产代码（E2E 通过 `VITE_DEV_SERVER_URL` 复用既有 file:// 分支）。
- 不改 CI。
- 不做真实音频播放/出声断言。
