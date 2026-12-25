# Crossnode 开发规则

适用于所有在本仓库工作的 Agent 及其子 Agent，涵盖前端、后端、原生桌面、资源、测试、脚本和文档。第 1、2 节每次改动都要遵守；第 3、4 节按改动内容查阅。

## 1. 在哪里改，怎么上线

用户的决定：`D:/PythonCode/Agent/work` 及其工作树是唯一的开发与发布源码（2026-11-01）；`main` 就是线上版本，每个会话在自己的工作树里改，合入后从 `main` 构建上线，不等待其他会话（2026-12-23）。

### 流程

1. **建工作树。** 主目录 `D:/PythonCode/Agent/work` 只用来合入和存放线上产物 `dist`，不要直接在里面改源码。会话开在主目录时，先运行 `git worktree add -b <分支名> ../.crossnode-worktrees/<名字> main`，再到新目录里改。
2. **准备工作树。** 在新工作树里运行 `node scripts/setup-worktree.ts`，它会链接 `node_modules` 并复制测试要用的辅助程序。
3. **改动并测试。** 见第 2 节“测试”。
4. **提交并上线。** 测试通过后提交，再运行 `npm run land -- tests/<相关测试>.test.ts`，不用问用户。它会在 `main` 前进时 rebase、重新检查、快进合入，然后构建并更新线上的前端、Host 和远端包。
5. **解决冲突。** rebase 冲突由发起合入的会话在自己的工作树里解决：保留双方的意图，`git add`、`git rebase --continue`，再运行一次 `npm run land`。双方意图矛盾、无法判断时才问用户。

推送和发布版本不在这个流程里，要用户明确要求才做。

### 何时生效

| 改动 | 构建方式 | 生效条件 |
|---|---|---|
| 前端 `packages/workbench/src` | `npm run land` | 刷新页面 |
| Host | `npm run land` | 重启 Crossnode |
| 远端包 | `npm run land` | 新会话自动使用 |
| `native/` 原生代码 | 合入后在主目录运行 `npm run build:desktop` | 重启 Crossnode |

### 容易出事的地方

- 不要用 `npm run build:workbench` 等命令直接写主目录的 `dist`，那样较旧的构建可能覆盖较新的构建。`native/` 是上表列出的例外。
- 工作树的 `node_modules` 与主目录共用，不要在工作树里运行普通的 `npm install`。新增依赖时：
  1. 在工作树运行 `npm install --package-lock-only --save-exact <包>@<版本>`，只改 `package.json` 和锁文件。
  2. 在主目录运行 `npm install --no-save <包>@<版本>`，装上包但不改主目录的文件，否则合入前的检查会找不到它。
  3. 合入后在主目录运行 `npm install`。
- 删除工作树前先解除其中的 `node_modules` 联接（`cmd /c rmdir node_modules`），否则 `git worktree remove --force` 会清空主目录的 `node_modules`。在 Crossnode 界面里删除时会自动处理。
- `../crossnode-dev` 和原 AppData 托管前端只供查阅历史：不在那里修改、构建或部署，不把新改动同步回去，也不拿它们覆盖当前源码。

## 2. 所有改动都适用

### 防止过度防御

新增或修改校验、拦截、锁、确认、审批、超时或重试上限、摘要或版本比较、按关键词决定 allow/deny、能力或版本门、错误分类、限制类文案之前，先读 [docs/over-defense/README.md](docs/over-defense/README.md) 的通用原则，再按其中“按改动定位模块”一节只读对应的模块文件。

- 每条拦截规则都要有双向测试：正常操作不被拦，真实风险仍会被拦。
- 用户反馈“被误拦”时，按 [11-testing-release.md](docs/over-defense/11-testing-release.md) 的 QA-7 处理。

### 测试

- 平时运行 `npm run check` 和受影响的测试：`node --test tests/<文件>.test.ts`。
- `npm test` 会先编译原生代码再跑全部测试，只在需要全量验证时使用。
- 不要为了让测试通过而删除测试或放宽断言。原本就失败的测试单独报告。

### 报告

源码、构建产物、运行中的应用、真实功能验收是四种不同的状态。报告时说明实际做到哪一步，以及用户还要做什么才能看到效果。

## 3. 改之前先读什么

| 要改的内容 | 先读 |
|---|---|
| 界面、样式、动效 | [DESIGN.md](DESIGN.md)、[PRODUCT.md](PRODUCT.md)；再看项目记忆里有没有对应的界面决定 |
| 右键菜单、前端文件分工 | [packages/workbench/src/README.md](packages/workbench/src/README.md) |
| 插件 | [docs/PLUGINS.md](docs/PLUGINS.md) |
| Claude | [原生接口档案](docs/CLAUDE_NATIVE_INTERFACES.md) |
| Codex | [原生接口档案](docs/CODEX_NATIVE_INTERFACES.md)、[适配进度](docs/CODEX_ADAPTATION_PROGRESS.md) |
| Antigravity、Gemini CLI | [原生接口档案](docs/ANTIGRAVITY_NATIVE_INTERFACES.md)及其中列出的分册 |
| DeepSeek Harness（`dsh`） | [原生接口档案](docs/DEEPSEEK_NATIVE_INTERFACES.md) |
| Grok | [原生接口档案](docs/GROK_NATIVE_INTERFACES.md) |
| Pi | [原生接口档案](docs/PI_NATIVE_INTERFACES.md) |
| ZCode | [原生接口档案](docs/ZCODE_NATIVE_INTERFACES.md) |
| MiniMax | 还没有接口档案，直接核对官方来源和 `packages/agent-host/src/minimax-runtime.ts`；额度见 [MINIMAX_PLAN_QUOTA.md](docs/MINIMAX_PLAN_QUOTA.md) |

## 4. 接入或修改 Agent

修改任何一家的启动、会话、权限、工具、配置或恢复逻辑时：

- **先核对再动手。** 查阅上表的档案，再核对官方来源、锁定的 SDK 和目标节点上实际安装的版本。
- **优先用公开的原生能力。** 自建替代实现要说明原生能力在什么具体条件下不适用。不得仅因 `--help` 没列出某个参数，就判定该能力不存在。
- **各家分别建模。** 不要把某一家的控制帧、登录状态或历史格式当作通用接口。
- **证据分开标注。** 官方文档、类型声明、本机帮助、隔离运行和线上模型验收不能互相代替；没验收的能力不标成已兼容。
- **同步档案。** 接口变化后更新对应的档案，以及已有的机器清单和覆盖报告。

各家特有的要求：

- **Codex**：区分 TypeScript SDK、Python SDK、App Server 和托管 API。完整客户端优先用官方 App Server，不要为了使用 SDK 而丢掉原生交互能力。核对所选 CLI 生成的 schema，未完成项留在适配进度里。
- **Antigravity / Gemini**：Antigravity CLI、Gemini CLI、Python Agent SDK、Google GenAI SDK 和托管 Agent 服务是不同的产品，分别处理。
- **DeepSeek**：官方 API、Harness 的 API-key 路由和账号路由分别处理。保留现有的会话恢复和本地权限执行，并记录哪些是旧版本兼容扩展、哪些是公开原生接口。
