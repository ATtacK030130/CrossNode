# Crossnode 接入准备与验收顺序

[返回总档案](../ANTIGRAVITY_NATIVE_INTERFACES.md)。本文件是设计建议和验收计划，不是已实现能力。

2026-11-11 后续状态：已完成 Windows CLI 1.5.4 本机 ACP 工具桥切片，独立 `antigravity` 身份、Host 审批、不可变图片展示、停止和准确会话恢复已经隔离验证。具体支持边界见[后续验收报告](../ANTIGRAVITY_BRIDGE_ACCEPTANCE_20261111.md)。以下保留接入前的规划；Gemini、远端和 macOS 没有随之开放。

## 选择入口之前先验证身份与能力

归档规划时 Crossnode 的 provider 枚举为 claude/codex/dsh。后续已新增独立 antigravity；仍无 Gemini provider。不得把 agy 伪装为 claude 后复用 Claude 帧解析和权限控制。

| 候选路径 | 已有依据 | 接入前必须补的验收 |
| --- | --- | --- |
| `agy acp` | [官方 ACP 入口](https://antigravity.google/docs/cli/acp/)声明 JSON-RPC stdio、复用 CLI 登录 | 目标版本支持情况；协商后的准确 capabilities；load/resume、cancel、审批、多模态、模型/模式配置与实际工具执行位置 |
| `agy` streaming print | [headless](https://antigravity.google/docs/cli/headless/)已公开多轮文本 NDJSON | 工具审批是否可由 Host 回答；不支持的控制/图片必须明确拒绝；准确输入确认与终态；不能冒充完整图形客户端 |
| Python Agent SDK | [SDK](https://antigravity.google/docs/sdk/overview)有工具、策略、流和生命周期接口 | 是否接受用户预期的认证与计费；与 CLI 历史是否互通；本地工具回调、取消、存储隔离、异常和实际 sandbox 状态 |
| Gemini CLI 独立适配 | [官方仓库](https://github.com/google-gemini/gemini-cli)及固定版本参考 | 当前账号服务资格、ACP/headless 具体版本、独立配置与会话目录；与 Antigravity 的迁移不视为协议兼容 |

建议先用精确目标版本验证 ACP 与 SDK 的工具审批/恢复能力，再决定主路径。文本 headless 可作有明确功能边界的起点；是否成为完整主路径取决于权限往返能否通过。不能为了“先跑通”默认跳过全部权限。

## P0：身份、执行位置与授权

- 节点身份包括主机指纹、SSH 登录用户、实际执行用户/HOME、程序路径/版本和原生配置范围；新节点沿用 root 登录、普通专用用户执行的规则。
- Google 个人订阅、Code Assist、API key、ADC/Vertex、SDK 认证分别识别；不要拿 Claude 的 Pro/Max 类型映射 Google 资格。
- API/ADC 可能涉及独立云项目和计费，不能悄悄替换用户的 CLI 登录路径。无可用认证时给出清晰状态，后台读取不自动登录。
- 远端原生 shell、文件和浏览器是在远端运行。Windows 项目工具必须走 Crossnode 本地工具桥及原 grant；接上 MCP 并不会自动重定向原生工具。
- SDK 固定包的默认策略与网页概述可能有差异，必须显式设置 capabilities/policies。请求 sandbox 后仍需核对实际可用状态，不将“已请求”当作“已隔离”。

## P1：会话、停止和断线恢复

- 原生 conversation ID 与 Crossnode conversation/turn/branch ID 分开；记录每次输入的接收证据、所属上下文和最终结果。
- 固定 cwd/project 与原生配置/存储目录。恢复时不用“最近会话”代替准确 ID，不因连接错误自动建立空上下文。
- 单独核实 resume、编辑旧消息、分支、文件回滚。未公开任意历史边界分支时明确列为暂不支持，不能靠复制全部私有历史伪造原生能力。
- 验证取消仅停止当前回复还是关闭整个运行器；停止确认后能否继续同一上下文。不要直接把 SIGTERM 当作等价的原生 interrupt。
- CNS 脱离 SSH 的 worker、持久事件日志、ACK 游标、未知结果对账继续保留。网络断线先查询原任务状态，不重放提示。
- 模型与工具调用输入、输出、Usage 都按对应协议去重。streaming 累计 usage 使用差分/原生单步信息，禁止再次累计整个会话统计。

## P2：配置、目录与交互

- 从官方模型目录接口读取标识、描述和 effort 能力；本机持久快照优先、后台检查去重，错误保留旧成功值并标注状态。
- 模型/模式切换只调用协商确认可用的接口。进程级参数与运行中可变选项分别记录。
- MCP 连接状态、工具 schema、授权范围和资源归属都按节点/账号/会话隔离；CLI Streamable HTTP 与 SDK SSE 的支持分别处理。
- 交互命令不是通用控制 RPC。用户问答、工具审批、外部网页授权分别确认取消、迟到答复、重新打开后的语义。
- 状态显示区分 CNS 准备、原生启动、等待审批、模型执行、工具执行、网络重连、补读进度与已完成。

## 隔离验收清单

| 验收场景 | 通过标准 |
| --- | --- |
| 无认证/过期认证/权限拒绝 | 失败明确，无模型重发，不泄露凭据 |
| 两个会话同时运行 | native ID、存储目录和授权互不混用 |
| 普通回复/工具调用/图片 | 实际模型输入、工具执行位置及支持边界均有证据 |
| 审批允许/拒绝/取消/迟到 | 回包绑定原请求，不扩大 grant |
| 停止后下一轮 | 准确确认停止，能复用的保留上下文 |
| 断线发生在输入提交前后 | 只执行一次；不确定时等待原任务对账 |
| 工具完成但回包丢失 | 返回原 operation 结果，不换幂等键重做 |
| Host 重启/SSH 重连 | 回接准确 worker，补读去重，无双进程写同一上下文 |
| 分支/编辑旧输入 | 仅在已验证原生边界上操作，文件结果另行核对 |
| CLI/SDK 升级与三平台 | 固定兼容矩阵；Linux 验收不冒充 Windows/macOS 验收 |

本轮只建立资料档案，未创建以上验收结果，也未对现有 Claude 会话做兼容改动。
