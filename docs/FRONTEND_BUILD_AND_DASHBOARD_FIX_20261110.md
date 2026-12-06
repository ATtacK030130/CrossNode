# 额度测试与构建产物修复（2026-11-10）

## 额度保持测试根因

`workbench-dashboard-retention-browser.test.ts` 原来用 `querySelector('.dashboard-usage-quota')` 等待 60%。界面按时间窗口排列，实际 DOM 为 `日 剩80%`、`周 剩60%`，首个元素不会变成周额度。测试的第一个此类错误在原第 189 行触发超时，后面 Codex 场景也有同类假设。

改为明确检查恰好两个额度窗口，并分别核对日 80%、周 60%。未放宽百分比、未延长超时，保留账号/提供方切换、手动刷新、旧回复隔离、临时失败保持、0% 和已确认不支持额度等全部断言。

本次没有修改 `ui-dashboard.tsx`、额度逻辑或共享时钟。原测试失败已复现，修正后完整测试连续 3 次通过；相关四个测试文件 40 项通过。此前 Hooks 报告中的仪表盘验证例外至此已解决。

## 构建与打包

- esbuild 使用 `write:false`，编译成功后才发布文件，失败编译不会破坏原构建。
- 发布前核对 `app.css` 已覆盖全部动态 CSS 输入，再舍弃重复的 `chunks/*.css` 及相应 source map；已有无引用分块 CSS 同时清理。
- `build-manifest.json` 记录当前有效输出的路径、大小和 SHA-256。
- 安装构建的 `--useBuild` 路径调用 `copyWorkbenchBuild`，只复制清单中的当前文件，并检查内容一致；旧分块、旧素材和 source map 不进入发布前端。缺少清单的旧构建须先重新构建。
- 开发目录仍保留旧哈希 JS/素材，供已经打开的窗口继续懒加载原版本。没有在构建前清空运行中的 `chunks/assets`，开发目录总大小因此不能代表发布大小。
- 源码打包白名单补上 `eslint.config.mjs`，确保导出的源码也具备 CI 使用的 lint 配置。

从实际混有旧哈希文件的 `dist/workbench` 复制到独立发布目录，结果为 **194 个文件、130,506,798 字节（约 130.5 MB / 124.5 MiB）**，分块 CSS 为 0。这里没有运行完整安装器制作流程，数字不代表安装包压缩大小。

测试覆盖连续两次构建、旧哈希仍可读取但不进入发布目录、旧素材排除、完整入口 CSS、失败编译保留前版，以及打包时内容发生变化的拒绝路径。

## 旧源码恢复副本

原 `.scratch/frontend-performance-20261110/removed-source` 保留，另新增：

`backups/source-archives/frontend-legacy-removed-20261110.zip`

包含 18 个 TS/TSX、1 个 CSS 和原始哈希清单。已从 ZIP 逐项读取并验证 19 个文件 SHA-256，与移除时清单完全一致；ZIP 自身 `.sha256` 同目录保存。此归档不参与构建或源码发布。它独立于 `.scratch`，仍是同机备份，不是异地备份。

## 验证

- `npm run check`、`npm run build:workbench` 通过。
- 新构建输出测试 2/2 通过。
- 安装运行时与懒加载相关测试 10/10 通过，无跳过。
- 额度保持测试连续 3 次通过，额度相关回归 40/40 通过，无跳过。
- 最终实际构建的完整页面隔离验收：项目管理→成员档案→设置，0 页面异常，仅一份 `app.css`。
- 未跑全库全部测试；未调用真实模型、修改生产会话、重启应用或制作/安装正式安装包。

证据在 `.scratch/frontend-build-fixes-20261110/`：`dashboard-result.json`、`dashboard-before.log`、`dashboard-after-{1,2,3}.log`、`dashboard-related.log`、`build-output-tests.log`、`packaging-regression.log`、`release-from-dev.json`。完整页面验收沿用 `.scratch/frontend-performance-20261110/split-full-app-smoke.json`，本轮已针对最终产物重跑。

新版已写入 `dist/workbench`；现有窗口未被强制刷新。无需为这些修改重启云端服务。
