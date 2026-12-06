# Codex 原生接口档案的机器清单

本目录是公开接口档案，不含用户配置、凭据或会话。采集日期：2026-11-13（Asia/Shanghai）。

## 来源和边界

- App Server：本机 `codex-cli 0.167.0-alpha.4.1` 的实际 schema 导出，默认及 `--experimental` 两种表面。该安装与 npm 最新稳定版本不是同一个版本。
- TypeScript SDK：官方 `@openai/codex-sdk@0.167.2` 发布包，声明和源码静态读取；未安装运行它。
- Python SDK：官方 `openai-codex==0.167.2` 发布 wheel，AST 静态读取；未导入执行它。
- CLI：本机公开 `--help` 中的命令树，递归只运行帮助命令。隐藏/未公开命令不属于这份有界清单。
- 官方说明：[App Server](https://learn.chatgpt.com/docs/app-server)、[Codex SDK](https://learn.chatgpt.com/docs/codex-sdk)。这些页面会更新；版本相关字段以已归档的对应可执行文件 schema 为准。

## 文件

| 文件 | 内容 |
|---|---|
| `app-server-inventory.json` | 全部四种方向联合类型的方法、实验表面、参数顶层字段/组合、现有代码和测试定位线索 |
| `METHOD_COVERAGE.md` | 上述280项方法的可读表格；不把字符串命中当成已验证的功能 |
| `sdk-inventory.json` | TS全部34项根导出、类方法与选项；Python全部37项根导出、公开类/方法/别名（172个公开方法定义） |
| `cli-inventory.json` | 75个公开命令节点（含根命令）及对应长选项、子命令；别名保留在帮助摘要 |
| `category-decisions.json` | 14类能力的产品关联、优先级、待完成项与不自动扩展产品的具体理由；每条协议项都引用对应决定 |
| `schema/*.json` | 对应本机实际版本的完整通用与v2 schema bundle，包含联合类型、嵌套参数、结果和通知结构 |
| `refresh-inventory.mjs` | 从已有公开采集物重建台账，不启动Agent |
| `capture-runtime.mjs` | 只执行版本、帮助及schema生成命令；不执行实际命令动作 |
| `extract-python-sdk.py` | 只通过AST检查已解压wheel，不导入SDK |
| `verify-inventory.mjs` / `inventory-verification.json` | 逐联合类型对照原始schema、SDK全部根导出和CLI子树，核对唯一性与产物SHA；只证明清单完整性 |

JSON字段 `in_default_generated_surface` 表示该方法出现在默认schema，并非长期稳定保证。`experimental_method` 是两个方法集合的差集，不能说明同名方法中的所有字段均非实验。方法可同时具有实验参数。

`implemented_needs_current_validation` 仅表示现有显式调用/处理；`source_references` 和 `test_references` 是精确字面量定位，可能包括能力探测或共享提供者逻辑，不能代替合同检查。实际实现与验收结论应记录在主档案覆盖报告，不通过删减方法清单使覆盖率看起来更高。

## 重建

1. 使用选定CLI绝对路径运行 `node docs/codex-native-reference/capture-runtime.mjs <codex-executable> <scratch-directory>`。
2. 在该私有scratch目录下载并解压指定官方 SDK 发布包。TS解压到 `package/`，Python wheel解压到 `python-sdk/`；不覆盖项目依赖或用户安装。
3. `python docs/codex-native-reference/extract-python-sdk.py <scratch-directory>/python-sdk/openai_codex <scratch-directory>/python-inventory.json`。
4. 修改版本元数据后运行 `node docs/codex-native-reference/refresh-inventory.mjs <scratch-directory>`。当前生成器锁定本次快照版本，不将新的版本静默标成旧版。
5. 核对四个方向计数、唯一ID、SDK根导出完整性、原始产物SHA-256；复核代码行号和状态。差异存在时逐项审查。
6. 运行 `node docs/codex-native-reference/verify-inventory.mjs` 并保留结果。功能变更仍须运行对应测试和实际版本验收；该清单校验不能代替它们。

本次采集器不需要API key、模型调用、账号登录或会话操作。完整schema来自OpenAI Codex公开生成工具；上游项目与SDK遵循其随发行版提供的Apache-2.0授权，归档保留来源和版本，不声称为Crossnode自行设计的接口。
