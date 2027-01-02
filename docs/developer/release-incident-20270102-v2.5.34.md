# 发版事故复盘：v2.5.34 Release 工作流发布失败

> 日期：2027-01-02 ｜ 影响版本：v2.5.34 ｜ 严重程度：低（仅发布延迟约 15 分钟，构建产物无损）

## 摘要

`v2.5.34` 标签推送触发的 **Release 工作流**在三平台构建全部成功后，「发布」job 失败。根因不是构建或脚本缺陷，而是**有人在 CI 构建期间手动通过 GitHub API 提前创建了正式（非草稿）Release**，与工作流的自动发布流程发生时序冲突：`publish-release.cjs` 的不可变保护检测到已存在的正式 Release 后主动拒绝执行。删除手动创建的空 Release 并重跑失败的 job 后恢复正常。

## 背景与时间线

| 时间（UTC+8） | 事件 |
| --- | --- |
| 11:02 | 推送附注标签 `v2.5.34`（指向 `5948024`），触发 Release 工作流 |
| 11:03 | 手动通过 REST API 创建正式 Release（正文为手写变更摘要，**无任何资产**），API 返回成功 |
| 11:03–11:13 | 三平台构建（win / mac / linux）全部成功，进入「发布」job |
| 11:13 | 发布 job 在「资产传齐后自动发布 GitHub Release」步骤失败 |
| 11:08–11:15 | 排查定位根因 → 删除手动 Release → 重跑失败的 job |
| 11:15 | 发布成功，Release 携带 9 个资产正式上线 |

## 现象

- GitHub Actions 的 **Release** 工作流整体 conclusion 为 `failure`。
- 失败仅发生在「发布」job 的最后一步 `资产传齐后自动发布 GitHub Release`；版本一致性校验与三平台构建均为 `success`。
- 仓库中却存在一个 `v2.5.34` 的正式 Release（非草稿），但**没有任何安装包资产**——与工作流「先建草稿、传齐资产再发布」的设计明显矛盾。

## 排查过程

1. **确认 Release 本体状态**：`GET /repos/{owner}/{repo}/releases/tags/v2.5.34` 返回 `draft: false` 且资产为空，说明「发布失败」指的不是 Release 缺失，而是工作流失败。
2. **定位失败 job 与步骤**：`GET /actions/runs/{run_id}/jobs` 显示仅「发布」job 的最后一步失败，三平台构建 job 全部成功——排除构建问题。
3. **阅读发布脚本**：`scripts/publish-release.cjs` 的设计流程为：
   1. 校验 tag 与 `package.json` 版本一致、CHANGELOG 版本节存在；
   2. 校验本地资产齐全（三平台安装包 + 版本号匹配）；
   3. **查询按标签的 Release：已存在正式（非草稿）Release → 直接 fail**；存在草稿 → 复用；否则新建草稿；
   4. 逐个上传资产（同名先删后传，4xx 不重试、5xx 重试 3 次）；
   5. 远端复核资产传齐后，才解除草稿状态正式发布。
4. **对齐时间线得出根因**：手动创建正式 Release（11:03）早于 publish job 执行（11:13）。job 查到已存在的非草稿 Release，命中不可变保护而主动退出。

## 根因

### 直接原因

`scripts/publish-release.cjs` 的不可变保护（发布 job 阶段）：

```js
const existing = await client.getReleaseByTag(tag).catch((e) => fail(`查询 Release 失败：${e.message}`))
if (existing && !existing.draft) {
  fail(`${tag} 已发布且为不可变 Release，禁止重跑；请 bump 新版本号`)
}
```

该保护是**有意设计**：防止重跑工作流时覆盖或污染已正式发布的 Release。工作流的注释也写明「已发布版本由 publish-release.cjs 拒绝重跑」。

### 时序冲突

项目的自动发布模型是「**草稿 → 传齐资产 → 解除草稿**」：

1. publish job 先创建（或复用）一个**草稿** Release；
2. 上传三平台安装包与 `latest*.yml` 更新元数据；
3. 远端复核资产齐全后，把草稿转正。

而手动提前创建的正式 Release：

- 抢占了标签对应的 Release 槽位，且**绕过了资产齐全校验**（正式版却零资产）；
- 让 publish job 的「复用草稿」分支失效，只能命中「正式 Release → 拒绝」分支。

> 这里的「不可变」指 Release 一旦转正，发布脚本不再改动它（包括补传资产），并非 GitHub 仓库层面的 Immutable Release 设置。

## 修复过程

1. **删除手动创建的正式 Release**（`DELETE /repos/{owner}/{repo}/releases/{id}`），**标签保留不动**；按标签复查返回 404 确认删除生效。
2. **重跑失败的 job**：`POST /repos/{owner}/{repo}/actions/runs/{run_id}/rerun-failed-jobs`。三平台构建的 artifact 仍保留在同一次 run 中，publish job 直接复用，无需重新构建。
3. 约 2 分钟后 publish job 成功，工作流终态 `completed / success`。
4. **验证发布结果**：Release `draft: false`，9 个资产齐全——`.exe` / `.dmg` / `.AppImage` 三平台安装包、各自的 `.blockmap`、`latest.yml` / `latest-mac.yml` / `latest-linux.yml` 更新元数据；正文由工作流按 CHANGELOG 对应版本节自动生成。

## 经验与规范

1. **发版只推标签，Release 交给工作流**。`v*` 标签推送后的完整链路是：`verify-version` → 三平台并行构建 → publish job 自动建草稿、传资产、传齐后转正。任何手动创建 Release 的动作都必须等该工作流完成后进行。
2. **不要在 CI 构建期间创建正式 Release**。如确需提前准备（例如手写正文），只能创建**草稿**（`draft: true`）——publish job 会复用已有草稿并刷新正文，两者兼容。
3. **发布 job 失败的修复路径**：不要重新触发整个工作流（会重建三平台）；用 `rerun-failed-jobs` 只重跑 publish，构建产物 artifact 直接复用。若失败原因是「已存在正式 Release」，先删除该 Release（保留标签）再重跑。
4. **不可变保护是最后一道防线**。它拦截的是「对已发布版本的重复操作」，说明发布链路上出现了计划外动作；遇到该报错应先查时间线找人为干预，而不是绕过保护。
5. **正式 Release 零资产是异常信号**。正常链路下资产不传齐脚本不会解除草稿；见到「正式但没有安装包」的 Release，基本可断定是绕过了工作流的手动产物。

## 相关文件与链接

- 发布脚本：`scripts/publish-release.cjs`（资产校验/上传/转正与不可变保护）
- 资产校验与正文生成：`scripts/lib/release-assets.cjs`
- 工作流定义：`.github/workflows/release.yml`（publish job）、`.github/workflows/release-build-platform.yml`（三平台构建）
- 事故对应工作流运行：`Release` workflow，事件 `push`，ref `v2.5.34`
- 恢复后的发布页：`https://github.com/Cyanflame123Git123Hub/qingyan-music-player/releases/tag/v2.5.34`
