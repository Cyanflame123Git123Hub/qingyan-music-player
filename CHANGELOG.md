# 更新日志

本项目所有显著变更均记录于此文件。

格式基于 [Keep a Changelog](https://keepachangelog.com/zh-CN/)，版本号遵循 [宽松语义化版本](https://semver.org/lang/zh-CN/)
（`X.Y.Z` 核心 + 可选 `-prerelease` 后缀，如 `2.0.0-alpha`）。

> 版本单一真源：`package.json` 的 `version` 字段。发布辅助：`pnpm release ...`（见 `scripts/release.cjs`）；
> 一致性校验：`pnpm verify:version`。

---

## [Unreleased]

### Added
- **版本管理流程完善**：
  - 渲染层版本显示去硬编码——设置页「关于」区改为从主进程 `app:get-info`（`getBuildVersion()`，
    构建期由 vite `define` 冻结的版本真源，回退 `app.getVersion()`）动态获取。
  - 新增 `scripts/lib/version.cjs` 版本纯函数（解析 / bump / prerelease / 比较，含单测）。
  - 新增 `scripts/release.cjs` CLI：`bump / set / tag / release`，支持 `--dry-run` / `--push`，
    默认仅本地建标签、不推送。
  - 新增 `scripts/verify-version.cjs`：校验版本单一真源贯穿构建链
    （package.json 合法性 + dist 内嵌版本一致性 + electron-builder 产物 appId/name），
    暴露为 `pnpm verify:version`。
  - 构建产物内嵌版本号：`vite.config.ts` 经 `define` 把 `__APP_VERSION__` 编译期替换进主进程 bundle。
  - 新增 `.github/workflows/release.yml`：tag 触发 + 版本一致性 gate + 构建发布。

---

## [2.0.0-alpha] - 2026-12-18

> 首个版本基线于 2026-10-19 建立（`7d14a81`）。本节汇总 alpha 期全部显著变更。

### Added
- **歌词页全库管理**：未播放态展示所有歌曲歌词列表，支持按名称搜索、「仅看缺失」筛选、
  同名 `.lrc` 自动关联、手动关联 `.lrc/.txt`、模态编辑器编辑保存（经 `lyric:write` 落盘）。
- **系统图标统一设计**：同源造型、尺寸分级（`logo.svg` / `logo-sm.svg`），托盘 / favicon / PWA 同源。
- **便携版 / 便携目录构建**：`build:portable` / `build:dir` npm 脚本，固化输出路径（`build-portable` / `build-latest`）。
- **构建签名**：`sign-build.cjs` / `prepare-wincodesign.cjs` / `pre-extract-winsign.ps1` 代码签名流程；
  无证书时自动降级为未签名。
- **数据治理**：实时同步配置、清理规则、保留期与审计回滚（governance 模块）。

### Fixed
- **迷你播放器切换无反应**：确立主进程为窗口状态权威源，`toggle / close / 托盘 / 销毁`
  全路径经 `broadcastMiniWindowState` 广播；渲染层启动问询 + 订阅纠正；
  `miniWindowVisible` 退出持久化（`persist.merge` 强制归零）。
- **可视化频谱静止**：`analyser` 旁路到 `gainNode` 上游（EQ 出口），静音 / 零音量时仍可见。
- **迷你窗口边缘灰带**：`mini.html` 透明背景被 `index.css` 涂实——内联 `!important` 透明修复。
- **迷你窗口阴影截断**：三态阴影全压进 20px 透明边距。
- **迷你窗口光标卡 grabbing**：拖拽失焦收尾双保险。
- **全局稳定性**：主进程 `uncaughtException` / `unhandledRejection` 兜底、窗口销毁竞态
  （`safeSend`）、插件沙箱定时器隔离、`tray:set-playing` 纯 try/catch。
- **迷你窗口入口兜底**：`mini.tsx` 补全局 `error` / `unhandledrejection`。
- **歌曲时长 0:00 自愈**：启动后对 `duration ≤ 0` 歌曲回填探测。
- **静态质量**：ESLint 清零 error，既有产品缺陷（播放队列 / 进度条可访问性 / 越界夹紧）修复。

### Changed
- 迷你播放器全面重构（定位 / 交互 / 健壮性 / 性能 / 可访问性）。
- E2E 音频夹具改为程序化重建（`prepareMusicFiles`），不再入库二进制资产。

### 基线（2026-10-19，`7d14a81`）
- 首个版本基线：事故恢复 src + P0/P1 修复。
- governance 模块：实时配置、基线测试、构建签名策略优化。

---

## 历史版本

更早的变更散落于 git 历史（`git log`），自 `7d14a81`（首个版本基线）起逐步沉淀至本文件。

<!-- 模板：
## [X.Y.Z] - YYYY-MM-DD
### Added / Changed / Fixed / Removed / Deprecated
- ...
-->
