# Claude 型号描述与 [1m] 适配（2026-11-10）

## 修复范围

原生初始化提供 `value`、`displayName`、`description`、`resolvedModel`。Crossnode 原来舍弃 description，菜单只显示 displayName 与别名；型号校验又拒绝带 `[1m]` 的 value，导致合法选项丢失。

- 目录投影、校验和持久缓存保留可选 description；描述变化纳入内容版本，因此后台更新会通知界面。旧缓存没有描述仍可读取。
- 菜单展示原生具体型号、选择值及描述；设置下拉框显示具体型号，选中后显示描述。描述作为普通文本渲染，支持长文本换行。
- 统一模型标识规则允许末尾一个原生 `[1m]`，总长最多 200；仍拒绝任意方括号内容、空白、控制字符和注入字符。覆盖档案、会话推理选项、目录和手动输入。
- 选择值原样保存和传递，不能用 `resolvedModel` 覆盖 value，否则会丢失原生上下文选择语义。权限、工具参数、resume 原生会话 ID 不受这次字段适配改变。

原生依据：[模型别名及扩展上下文](https://code.claude.com/docs/en/model-config#model-aliases)、[SDK ModelInfo](https://code.claude.com/docs/en/agent-sdk/typescript#modelinfo)。固定 SDK 为 0.3.312；本次真实节点 CLI 为 2.1.322。官方契约、现场返回和隔离测试分开记录。

## 美国9区实测

- 节点为“美9区-Claude Code”对应的 root 执行身份，CLI 登录状态为 claude.ai Pro。
- 初次现场原始目录为五项，其中 `claude-fable-5-1[1m]` 会被旧校验过滤；该原始模型元数据已脱敏保存为测试 fixture。
- 修复后的生产元数据读取器重新检查时，原生已返回 **14 项**完整目录，包括 Fable 5.2 等，全部保留具体型号与描述。没有硬编码补齐数量或用另一节点的模型替换。
- 本次复查约 2.8 秒（包含已连接后的读取与缓存验证，不代表一般首次连接性能），元数据写入该节点原有缓存身份。更新前后本机 conversations、conversation_turns、agent_sessions、grants、session_durable_turns 内容摘要一致。
- 单独新建的临时 CLI 进程收到 `claude-fable-5-1[1m]`、`opus[1m]` 的 `apply_flag_settings`，均返回 success；未发送用户消息，不保存新会话。此验证证明原生设置接口接受标识，不声称测试了付费推理或账号所有模型的实际可用性。
- 用户正常重开后，正确路径的新版 Host 于 **18:40:39 CST** 启动，晚于构建；启动后台检查于 **18:40:58 CST** 成功完成，缓存仍为 14 项且全部含描述，无刷新错误。

没有主动改变既有会话模型、授权、执行任务或恢复协议。没有进行真实模型推理。

## 验证证据

`.scratch/us9-model-diagnosis-20261110/`：

- `result.json`：初次五项原生响应。
- `acceptance.json`：新读取器实际服务器读取、14项、缓存保存及保护状态校验。
- `suffix-result.json`：两个 [1m] 设置的原生成功回执。
- `loaded.json`：新版 Host 启动时间与正确路径校验。
- `ui-validation.log`：6项真实浏览器用例，覆盖具体型号/描述、键盘选择 [1m]、手动输入、刷新保持可选及身份隔离。

新增元数据缓存测试验证描述和原生后缀在重开数据库后仍保留，描述变化更新版本。标识测试验证保存、恢复参数和原生设置回执，不放宽权限。

类型检查、前端、Host、远端组件构建和契约生成均完成。前端浏览器验收使用隔离数据，生产窗口的实际点选未代用户操作。

最终回归：13个相关测试文件共107项全部通过，0失败、0跳过（regression-final.log）。初次广回归的5项失败来自 agent-profile-api 测试假CLI仍等待stdin EOF，不响应现有原生初始化握手；已仅修复夹具为按行回复控制帧，原断言和超时未放宽。该文件14项重跑通过，最终整组107项通过。类型检查通过，lint为0错误及77个此前已审查告警。

重启后目录确认另存 restart-check.json：14项均含原生description和resolved_model；刷新错误为空。
