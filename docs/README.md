# 文档目录

本目录仅保存可公开的分发文档：

| 路径 | 内容 |
|---|---|
| [architecture.md](./architecture.md) | 应用分层架构与插件开发规范 |
| [developer/plugins.md](./developer/plugins.md) | 插件开发完整指南（清单、权限、生命周期、上下文、事件、配置、沙盒与测试） |
| [user/](./user/index.md) | 面向最终用户的使用指南、常见问题、隐私声明、版本记录与反馈渠道（VitePress 源目录） |
| `.vitepress/config.ts` | 用户文档站的 VitePress 配置（仅构建 `docs/user/`） |

## 用户文档站

- 在线站点：<https://musicplayer.cyanflame.cn/>（自定义域名；GitHub Pages 项目站点 `https://cyanflame123git123hub.github.io/qingyan-music-player/` 为同源镜像）
- 本地预览：`pnpm docs:dev`
- 本地构建：`pnpm docs:build`（产物在 `docs/.vitepress/dist/`，已被 `.gitignore` 忽略）
- 本地预览构建产物：`pnpm docs:preview`
- 自动部署：推送到 `main` 且改动涉及 `docs/**`、`package.json`、`pnpm-lock.yaml`、`CHANGELOG.md` 或文档工作流时，`.github/workflows/docs.yml` 运行门禁并发布到 GitHub Pages（仓库需将 Pages 的 Source 设为 GitHub Actions）。
- 基路径：默认 `/`（适配自定义域名根路径）；如需部署到项目站点子路径，在构建环境设置 `DOCS_BASE`（例如 `DOCS_BASE=/qingyan-music-player/`）。
- 站点只发布 `docs/user/`，不会包含 `architecture.md` 或 `docs/.vitepress/` 之外的内容。

## 维护约定

- 内部审计报告、改进计划、打包/发布记录、代码签名说明等仅供维护者使用，**不入公开仓库**，保存在本地忽略目录 `.workbuddy/private-docs/`（或私有仓库）。
- 公开文档只能放在 `docs/README.md`、`docs/architecture.md`、`docs/developer/**.md`、`docs/user/**.md`；VitePress 除 `config.*` 外的主题/脚本/产物不得入库。
- 新增公开文档前运行 `pnpm verify:public-docs`，确认无本机路径、口令、令牌等敏感信息；CI 与文档站构建均已固化为必过门禁。
- 静态文档站只构建 `docs/user/`，不得改为部署整个 `docs/` 目录。
