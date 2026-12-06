# Agent 路径加载与测试（2026-10-26）

登记流程：选择运行位置与产品 → 选择程序/安装目录 → 自动加载连接信息 → 保存连接。启动与模型测试均为可选。

加载的是可复用 Agent 档案，`node_id` 仍指向执行机器，不另建 SSH 服务器节点。主登记表单不再要求模型、推理强度、联网搜索或手工 provider JSON。模型/强度在测试、配队和会话中选择；测试选择不写入新档案的默认值。启动检查与真实模型验证分别显示，推理必须由用户明确发起。

## Owner API

`agent_profiles.load` 接受：

```json
{
  "profile": { "provider": "dsh", "node_id": "local" },
  "location": "D:\\PythonCode\\Agent\\deepseek-harness",
  "include_catalog": false
}
```

`location` 支持安装目录、CLI 程序、已识别 npm 启动器和入口脚本；Node 运行时与参数自动解析。远端省略位置时使用节点已登记路径，在该执行用户下运行 stdin bundle。未连接返回 `NODE_DISCONNECTED`。

返回 `profile`、`catalog`、`loaded`、`configuration_ready`、`issues` 和固定的 `model_called:false`、`registered:false`。加载不注册档案、不改原生配置、不创建运行目录；原有 create/update 接口负责保存。Agent 的隔离预览不得调用此 Owner 接口。

`include_catalog` 缺省为 `true`，保持旧调用行为。添加界面使用 `false`，先返回可保存的连接信息，`catalog.reason` 为 `MODEL_CATALOG_DEFERRED`；该占位不写入模型缓存，也不表示模型读取失败。模型列表由界面在后台独立读取，等待模型列表不会阻塞添加。

远端独立加载组件经过 Brotli 压缩后沿 SSH stdin 传输，并在内存中还原运行，不写入目标文件。一次加载的 25 秒总时限包括 SSH 准备、排队、传输与返回；超时或取消会关闭此次专属通道，迟到通道不会继续上传。界面设 30 秒等待上限，并支持停止与重试；切换选择会取消旧 HTTP 等待，旧结果不能覆盖新的选择。

加载结果还包含 `existing_profile`（已有活动连接或 `null`）。本机默认认证目录的隐式/显式引用视为同一连接，显示名称、模型、强度和配置摘要不用于区分连接。不同执行节点、程序入口、账号目录、原生配置名或凭据变量引用保持独立。

`agent_profiles.create` 在写入事务中再次检查连接身份；若已存在，返回原档案并保留其设置，不创建新记录。调用方必须使用返回的 `id`，不能假定请求中的随机 ID 已被写入。更新不能变成另一个已有连接；归档记录及其历史不参与活动连接查重。

`system.select_file.kind` 新增 `directory`，打开本机文件夹选择器，只返回路径。

## DSH 原生配置

保留 `provider_file`；增加 `native_config:{kind:'dsh',home,profile:'web',provider,provider_sha256,catalog_sha256}`。`home` 和 `provider_file` 二选一。原生 home 是读取来源，`dsh.home` 是自动分配的隔离运行目录。

只把 `profiles/<profile>/cordis.yml` 与 `cordis.patch.yml` 当数据解析，读取已支持路由和默认模型；不执行插件、Hooks 或个人工具。YAML 有体积、条目、别名与路径限制，错误不含源文件片段。加载完整的所有受支持路由目录，保留每条路由各模型的推理档位；同名模型以路由和模型 ID 共同区分。选中默认路由及其默认值保持 provider_sha256，另外以 catalog_sha256 固定完整路由目录和默认值，主题变化不使连接失效。路由变更需重新加载，不支持的认证/协议明确报错。

加载和模型列表读取不读密钥。测试/会话启动时优先使用运行节点已有的环境变量；缺失时只从明确原生 home 下 `.credentials.yaml` 的版本 1 `refs` 中读取所选 `apiKeyEnv`。值只进入该执行节点子进程内存，不进入档案、API 返回或跨节点传输。不导入其他凭据或 OAuth records。

仅允许受限的非认证 `x-opencode-session` header，兼容 OpenCode Go。内嵌密钥、认证 headers 和可执行 provider 配置仍拒绝。

DSH 登记允许不指定模型；运行时使用任务显式选择或固定的原生默认模型，均缺失时报 `MODEL_REQUIRED`。当前未实现原生联网搜索，主登记表单不再展示禁用选项。

## 配队

团队成员新增可选 `runtime_options:{model,reasoning_effort,model_provider}`，作为初始任务设置。之后 `teams.member_options.set` 的保存值优先；`sessions.options.set` 仍用于下一轮。model_provider 仅用于 DSH，模型选择分别传模型 ID 与所属路由，实际 SDK 初始化、受控 profile 和凭据解析使用同一条路由。凭据只解析本次选中的路由；其他未选路由缺少 key 不阻止本次任务。旧档案没有完整目录摘要时，跨路由使用前须在编辑页重新加载并保存，不能默许更换接口。所有路由都保留原生 api 省略语义，由目标 DSH 的已安装模型目录解析；不按厂商名称设特例、不猜协议。元数据已加载不等于目标运行时支持；原生目录无法解析的路由仍需启动/调用检查确认，不允许静默切换协议。当前回复、执行路径和权限校验保持原有语义。

## 表单状态

显示名不参与执行输入的加载标识或测试配置指纹。改名保留已加载目录、模型和强度；只在程序位置、产品或运行节点变更时清空它们。同连接手动刷新保留旧列表直至新目录返回。手动指定后重新选择已发现模型或 Agent 默认，立即关闭手动输入。

## 验证

`tests/agent-loading.test.ts` 覆盖安装目录、模型/强度、禁止自动执行/登记、选中凭据隔离、摘要变更、非法数据与 Owner 权限。合成测试不代表真实模型验证。

## 通用性验收

模型数量、路由名称、默认模型、模型 ID 和推理档位全部来自目标执行节点上的配置/CLI，不包含用户安装路径或厂商模型清单。DSH 支持已声明的数据格式；Codex、Claude 按各自 CLI 的目录能力读取。协议和认证格式不支持时保留明确原因，不把目录加载当成模型已可用。

回归覆盖随机临时安装/账号目录、非 web 配置名、YAML 基础层与覆盖层、provider JSON、1/3/6 个任意名称路由、同名模型的不同强度，以及模型和路由新增/删除后的重新读取。远端发布的 stdin runner 与本地读取结果对比，不连接用户服务器、不调用真实模型。

目录有资源保护上限（每路由 256 个模型、总计 500 个，解析深度/体积也受限）；超限返回 MODEL_CATALOG_LIMIT 或配置格式错误，不能静默截断后宣称完整。
