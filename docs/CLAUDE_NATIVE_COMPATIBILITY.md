# Claude 原生适配兼容验收

更新时间：2026-11-10，Asia/Shanghai。与 [原生接口档案](CLAUDE_NATIVE_INTERFACES.md) 配套；不把 SDK 类型或版本号范围视为实测通过。

## 固定验收入口

`scripts/accept-claude-native.ts` 是显式执行的真实 CLI 验收，不安装 CLI、不登录、不读取用户会话。通过生产 `createClaudeRuntime`，在独立 HOME、配置、临时项目及回环合成模型服务中验证：

1. 首次启动并完成输入。
2. 原生 Write 经回调明确拒绝，模型收到错误工具结果，目标文件确实不存在。
3. 在进行中的输出上停止；记录原生中断是否有充分证据可复用，不把 ACK 当结束。
4. 停止后明确下一条输入继续原 native ID。
5. 关闭进程后按相同 ID 恢复。
6. 指定输入之前分支，生成不同 ID；实际模型输入保留前文并排除被编辑输入。
7. 分支关闭后重开，再检查同子 ID 和模型输入。

命令示例：

```text
node scripts/accept-claude-native.ts --execute --executable <已安装的 CLI 绝对路径> --output <报告绝对路径>
```

报告保存平台、架构、Node/CLI/SDK 版本、阶段结果、输入 marker、拒绝证据及执行入口哈希。只使用合成提示和模型数据；不把这些耗时当成正式模型速度。脚本保留专属临时目录供复核，不自动删除其它临时文件。

脚本为隔离设置来源传入 `--setting-sources ''`，因此本次脚本中的历史分支使用 SDK 复制回退。Linux 原生截断快路径的验收另见其专项记录，不能混记。Windows 的真实适配通过也不自动开启尚未覆盖的原生截断快路径。

## 平台与能力矩阵

| 环境 | 本次状态 | 已覆盖 | 尚不能声称 |
| --- | --- | --- | --- |
| Windows x64，CLI 2.1.316 / SDK 0.3.312 / Node 24 | 7 项通过 | 原适配器、拒绝无副作用、热停止、同 ID 恢复、SDK 分支重开 | SSH 恢复；Windows 原生截断快路径 |
| Linux x64，CLI 2.1.311 / SDK 0.3.312 / Node 18.19.1，真实 dev 用户 | 7 项通过 | 同上；独立网络 namespace 的回环模型 | 不能单由该脚本推断完整 Host 授权恢复 |
| Linux 原生截断 + 持久控制链 | 专项证据单列 | 既有精确边界、原上下文；本轮整合断线/授权验收另存报告 | 更早多轮截断不能去掉原生 guard |
| macOS arm64 / x64 | 自动化入口已添加；2026-11-10 用户明确暂缓实际验收 | 恢复测试后执行同一套 CLI 验收及适配回归 | 不声称已通过或具有 Linux 快路径能力 |
| 未来 CLI 版本 | 未验证 | 必须指定确切版本重新运行 | 不把新版本号较大当成完整兼容 |

本次工作区证据：

- Windows：`.scratch/claude-remaining-20261110/compatibility/windows-2.1.316-verified.json`。
- Linux：`.scratch/claude-remaining-20261110/dialog/linux-compatibility.json`、`LINUX_COMPATIBILITY.md`。
- 先前 Linux 原生截断：`.scratch/claude-five-optimizations-20261110/fork-server.json`、`fork-verification.json`。
- 完整 SSH/Host 链：`.scratch/claude-remaining-20261110/server-full-chain.json`；其存在不代表通过，检查 `passed` 与实际 case。

## 后续版本检查

已加入 `.github/workflows/claude-native-compatibility.yml`，手动输入固定 CLI 版本，四个平台分别执行真实 CLI 和权限/停止/恢复回归，并上传报告。无需账户 Token 或模型密钥；模型为本地测试服务。工作流文件已落地不等于 GitHub 已执行，此轮没有因此上传整个工作区或发布未验收版本。

升级时先在隔离目录安装指定官方 CLI，再验收；已有 CLI 和 SDK 固定版本不被脚本升级。真实 SSH 断线、收到工具执行结果之前的断线、权限撤销及 Host 恢复仍需生产链专项，不能用本地回环通过替代。

## 原生 dialog 核实进展

固定 SDK `0.3.312` 有 `onUserDialog` / `supportedDialogKinds`，但具体 kind 的 payload/result 只给出宽泛类型。针对 `refusal_fallback_prompt` 的真实 CLI `2.1.311` 隔离实验，在声明/不声明两种情况下均得到 refusal 错误而没有 dialog。这不证明接口不存在，也不足以实现选项、回答及恢复语义。

上述是前一轮观察，现已查明该合成类别不满足目标模型的回退路径。后续使用官方公开配置、明确源/目标模型和合成 cyber 类别，在 Windows 2.1.316、Linux 2.1.311 实际触发该 kind，并验证选择、取消、重新对账、中断和后续轮。具体版本契约及证据见 [原生对话框档案](CLAUDE_NATIVE_DIALOG_CONTRACT.md)。仅接入已核实 kind；仍不假取消或回答其它未知 kind。

macOS 在 GitHub 无法启动 runner 且没有可用 Mac 的条件下，由用户于 2026-11-10 明确暂缓；没有为此修改工作流、上传项目或把未运行的检查记为通过。

官方来源：[TypeScript SDK](https://code.claude.com/docs/en/agent-sdk/typescript)、[配置](https://code.claude.com/docs/en/agent-sdk/configuration)、[会话](https://code.claude.com/docs/en/agent-sdk/sessions)。本地声明、网页快照及实测结论分别记录，不互相替代。
