# Agent 配置与图片输入接入

2026-11-02 启动性能增量：新建空白会话不启动 DSH，首次发送才创建运行进程。同一会话连续回合复用驻留进程；取消、应用重启、运行配置变化，或同一 DSH home 被其他会话占用后，可能需要重新启动并恢复原生会话。不同会话没有共用模型上下文。

对于可确认的官方 Node CLI，Crossnode 通过该安装提供的公开 `boot()` 接口加载自己的完整插件清单，省去通用 CLI 对整套安装依赖的扫描。SDK 启动校验、权限守卫、代理与退出流程仍执行；自定义启动器或无法解析的安装保留原 CLI 路径。本地 Host 每次进程生命周期只观测一次系统启动标识，并经私有 bootstrap 传给本地 worker，避免重复 Windows PowerShell/CIM 查询；远端仍观测自身系统，旧锁恢复仍核对文件系统与精确租约。

本机隔离、无模型初始化测量约从 10.74 秒降至 4.01 秒；这不是模型首字延迟或所有机器的保证。初始化后仍需等待供应商返回模型输出。

2026-10-26 增量：已支持 [按路径自动加载 Agent](AGENT_PATH_LOADING.md)。DSH 可读取原生配置中的模型/强度及固定的认证引用，登记不再强制指定模型；模型在测试、团队或会话中选择。以下旧示例的显式模型和手工 JSON 仍兼容。

更新：2026-10-24。本文说明已实现的后端和 TypeScript SDK，不代表配置页面已经完成。目标是让用户在界面选择已安装的 Claude Code、Codex 或 DeepseekHarness，再选择项目并开始工作；下面的代码供前端接入，不是要求用户日常手拼 JSON。

后续后端增量已落地：可选 `native_config`、`agent_profiles.diagnose` 见 [原生配置引用与非推理诊断](NATIVE_AGENT_CONFIGURATION.md)；Skills/MCP 的登记、分配、有效预览及会话权限见 [扩展后端契约](EXTENSION_BACKEND.md)。下文的默认 DSH 组合和 `probe` 行为继续兼容，不代表这些新增接口不存在。

## 1. 配置档案与 Owner API

`provider` 仅支持 `claude`、`codex`、`dsh`，不是任意模型服务或自建 Agent 循环。Agent 在 `node_id` 指定的节点运行；项目文件、命令执行和权限检查仍由所选项目 Host 负责。远端节点须先登记并建立受指纹校验的 SSH 连接。

所有方法使用现有同源 Owner API `POST /api/v1/rpc` 和 HttpOnly Cookie。浏览器使用 `CrossnodeClient`；不要向 Agent 暴露 Owner API、SSH 密码或 capability。参数真源为 [contracts.ts](../packages/coordinator/src/contracts.ts)，传输与鉴权见 [BACKEND_API.md](BACKEND_API.md)。

| 方法                     | 参数                             | 行为                                                   |
| ------------------------ | -------------------------------- | ------------------------------------------------------ |
| `agent_profiles.create`  | 完整档案配置                     | 新建，`revision=1`；不启动 Agent                       |
| `agent_profiles.list`    | `{include_archived?:boolean}`    | 默认隐藏已归档档案                                     |
| `agent_profiles.get`     | `{id}`                           | 读取当前版本，包含归档状态                             |
| `agent_profiles.update`  | `{id,expected_revision,profile}` | 完整替换配置，不改变 ID；过期版本报 `VERSION_CONFLICT` |
| `agent_profiles.archive` | `{id,expected_revision}`         | 归档并保留历史及 ID，不永久删除、不取消现有会话        |
| `agent_profiles.delete`  | `{id,expected_revision}`         | 仅限已归档档案；从所有列表永久移除，已有会话记录仍可解析 |
| `agent_profiles.history` | `{id,limit?}`                    | 新版本在前；默认 20、最多 100 条                       |
| `agent_profiles.preview` | `{id}`                           | 纯配置预览、运行位置及有效配置 hash；不启动任何进程    |
| `agent_profiles.probe`   | `{id}`                           | 有界执行 `--version`，返回版本和探测边界               |

档案配置包含 `id/name/node_id/provider`，以及可选 `executable/model/reasoning_effort/max_turns/dsh`。默认 `executable_args=[]`、`environment_keys=[]`、`web_search='disabled'`。实际启动需要运行节点上的绝对可执行文件路径；远端可使用节点登记的 `remote_claude/remote_codex/remote_dsh`。`executable_args` 仅允许一个绝对 `.js/.mjs/.cjs` 包装器路径，不提供任意命令参数覆盖。

`max_turns` 只适用于 Claude；Claude 搜索允许 `disabled/live`，Codex 允许 `disabled/cached/live`，DSH 本批只允许 `disabled`。`reasoning_effort` 使用短 ASCII 标识，不用过时的跨模型固定列表；最终是否支持由实际 Agent/模型校验，不自动换模型或降级。秘密字段、环境变量值和额外配置字段会被拒绝。

返回档案为配置字段加 `revision/created_at/updated_at/archived_at`。更新不影响已经运行的会话；无变化的保存不增加版本。归档后不能新启动或编辑，历史仍可查看。

例如，对同源 `/api/v1/rpc` 发送以下请求体（同时使用已有 Owner Cookie、`X-Crossnode-Control: 1` 和 JSON Content-Type），可以预览已保存的档案：

```json
{
  "api_version": "1",
  "request_id": "preview-example-1",
  "method": "agent_profiles.preview",
  "params": { "id": "claude-local" }
}
```

### SDK 配置示例

以下为放在 `packages/workbench/src/` 中的同源前端代码。路径应来自用户选择的已安装程序；示例没有秘密值。

```ts
import { CrossnodeClient } from '../../client/src/index.ts';
import type { RpcParams } from '../../client/src/index.ts';

const api = new CrossnodeClient();
const config: RpcParams<'agent_profiles.create'> = {
  id: 'claude-local',
  name: '本机 Claude Code',
  node_id: 'local',
  provider: 'claude',
  executable: String.raw`C:\AgentRuntimes\claude.exe`, // 改为实际安装路径
  web_search: 'live',
  environment_keys: [], // 使用运行节点已有登录；不复制登录文件
};
const createRequestId = crypto.randomUUID(); // 提交前保存在当前表单意图中
const saved = await api.call('agent_profiles.create', config, { requestId: createRequestId });
const preview = await api.call('agent_profiles.preview', { id: saved.id });
const probe = await api.call('agent_profiles.probe', { id: saved.id });

// 编辑器维护纯配置草稿，不把 revision/时间戳等返回元数据塞回 profile。
const edited = await api.call('agent_profiles.update', {
  id: saved.id,
  expected_revision: saved.revision,
  profile: { ...config, name: '本机 Claude Code · 日常开发' },
});
```

遇到 `VERSION_CONFLICT` 保留用户草稿，展示最新档案再确认。网络结果未知时保留原 `requestId` 并核对状态；不要重新执行整段流程生成另一套 ID。界面应将“保存”“预览”“检查程序”和“开始会话”分开。

## 2. 会话绑定、快照与恢复

新 `sessions.create` 分支使用：

```ts
const sessionId = crypto.randomUUID(); // 一次新用户意图生成一次
const selected = await api.call('agent_profiles.get', { id: edited.id });
const grant = await api.call('grants.issue', {
  project_id: 'my-project', // 已打开项目的真实 ID
  session_id: sessionId,
  modes: ['read'],
});
const session = await api.call('sessions.create', {
  id: sessionId,
  project_id: 'my-project',
  grant_id: grant.id,
  agent_profile_id: selected.id,
  expected_profile_revision: selected.revision,
  prompt: '先阅读项目规则，再总结当前结构。',
  idempotency_key: sessionId,
  timeout_ms: 600000,
});
```

该分支不接受 `node_id/provider/model/local_executable/local_executable_args` 覆盖。旧的显式节点/程序参数接口仍兼容 Claude 和 Codex；DSH 必须使用受控档案。`timeout_ms:null` 表示不设置总超时；可选 `resume_from/auto_renew_grant/idle_warning_ms/attachments` 保留原语义。授权续期、模型运行期限和无活动提醒是不同设置。

`session.agent_profile` 保存创建时的 `profile_id/profile_revision/runtime_hash`、程序、模型和运行设置快照。档案修改不改旧快照；原 `idempotency_key` 重发返回原会话，即使档案后来已编辑或归档，也不会偷偷再运行。新会话使用当前 revision；仅显示名称变化时，已有会话及仍携带旧版本的启动请求可采用当前兼容版本，无需重新确认。程序、模型、节点及运行配置变化仍需按现有流程确认。

恢复还要求同项目、节点、Agent 产品、已知的完成/失败/取消会话及原生会话 ID，并且有效运行配置 hash 一致；服务器身份或运行路径变化也会阻止恢复。仅修改档案显示名不改变运行 hash。`unknown` 不能作为已确认完成的会话恢复；改配置后应开始新会话。`succeeded` 表示适配器观察到模型终态，不等于本地测试通过或用户验收。

## 3. 环境变量与程序探测

`environment_keys` 只保存变量名，例如 `['DEEPSEEK_API_KEY','HTTPS_PROXY']`，在 **Agent 实际运行节点的进程环境** 中解析。远端启动不会把本机密钥值复制上云，也不会自动读取交互 shell 的配置文件。没有凭据保险库或环境变量值编辑界面。

`NODE_OPTIONS/LD_*/DYLD_*/HOME/DSH_HOME/CODEX_HOME/CROSSNODE_*` 等注入或隔离控制变量被拒绝；系统运行所需变量由受控继承提供。本地缺失引用在创建会话前报 `ENVIRONMENT_UNAVAILABLE`；远端运行时缺失会失败，不退回本机变量。

`probe` 只执行 `--version`，不登录、不调用模型，也不运行项目工具。`available:true` 不是“账号可用”或“模型已验证”。应显示 `authentication:'not_checked'`、`model_called:false`、`tool_roundtrip_verified:false` 和 `image_model_verified:false`。本地会检查所选环境变量是否存在；远端 `environment_checked:false`，不可把它说成远端凭据检查成功。探测期间档案或节点运行配置变化会返回 `stale:true`，不能将旧结果展示成当前配置验证。

## 4. DeepseekHarness 首版范围

DSH 使用原产品 SDK 运行时，但首版只加载 Crossnode 受控组合：

```ts
function makeDshConfig(modelIdFromPicker: string): RpcParams<'agent_profiles.create'> {
  return {
    id: 'dsh-local',
    name: '本机 DeepseekHarness',
    provider: 'dsh',
    node_id: 'local',
    executable: String.raw`C:\Program Files\nodejs\node.exe`,
    executable_args: [String.raw`C:\AgentRuntimes\deepseek-harness\apps\cli\lib\bin.js`],
    model: modelIdFromPicker, // 必须是当前安装版本支持的实际模型 ID
    environment_keys: ['DEEPSEEK_API_KEY'], // 只有名称，不填写值
    dsh: {
      home: String.raw`C:\CrossnodeState\dsh-private`, // 新的独立私有目录
      profile: 'crossnode',
      provider: 'deepseek-official',
      patches: [],
    },
  };
}
```

Crossnode 本机主程序要求 Node 24；当前 DSH 的 engines 声明为 `^22.19.0 || >=24.0.0`，本工程验证环境为 Node 24.19.0。不要把部分远端桥接脚本的 Node 18 兼容性当成 DSH 的要求。

不导入已有个人 DSH profile、额外插件、任意 patch、home/runtime `.env` 或原生 shell/文件工具。每次运行生成独立配置，使用执行器 guard 限制为 `mcp__crossnode__*`。当前官方 provider 通过显式 `DEEPSEEK_API_KEY` 环境引用使用凭据；不会迁移已有个人凭据库。

同一 home 一次只允许一个受控运行。它不能与任何已登记本地项目重叠，祖先 junction 和未创建的子目录也会检查；已有/历史/归档 home 不能反向登记为项目。远端 home 应由运行用户持有、私有且可写；不使用项目目录或共享可写目录。

正常退出会释放运行 lease。Windows 用户取消时，在所属 Job 结束后仅清理该次运行的匹配 lease，不能删另一个运行的锁。协调器崩溃、断电或未确认的远端终止可能留下锁：此时报告 `BUSY`，需要明确核对后恢复，不根据旧 PID 盲目杀进程或自动删锁。格式 marker 和工具 guard 不等于 OS 安全沙箱，不能抵御同 OS 账户或管理员修改程序/文件。

本节历史记录中的真实 DSH 验证仅到无模型初始化、MCP 挂接与 guard 就绪；当时的无模型探测记录为 `probe_only`、`model_called:false`。历史本地证据未随源码分发，不代表当前版本验证结果。协议 fixture 的完成、取消和恢复测试，不代表真实 DSH 模型推理、真实模型恢复或视觉理解已经通过。

## 5. 上传图片与视觉工具

Owner 接口 `artifacts.import_image` 接收 `{project_id,label,mime_type:'image/png',image_base64}`，返回项目内不可变产物元数据和 ID。它验证完整 PNG、大小和完整性，不开放任意本机路径读取；这是视觉工具和旧调用保留的 1 MiB 窄接口。普通对话图片与文件统一使用 `artifacts.import_file`，单项20 MiB，保留 PNG/JPEG/WebP/GIF 的类型。会话按选中的 Agent profile 校验原生能力，再与 Crossnode 传输上限取较小值：DSH 原生最多20张、单张20 MiB、消息图片总量200 MiB；Codex 官方请求最多1500张、总载荷512 MiB；Claude API按保守的100张、单张10 MiB、标准请求32 MiB处理，Claude.ai或其他中转路由可能更小。当前 Crossnode 可用上限为单项20 MiB、消息图片合计50 MiB、附件总数1500，因此界面显示的是有效值而不是未经传输验证的官方最大值。视频/PDF等以文件引用交给Agent，不宣称原生媒体理解。对话使用 `attachments:[{artifact_id}]`；完整接口与限制见 [对话附件说明](CONVERSATION_ATTACHMENTS.md)。

以下函数由界面文件选择器调用；`requestId` 应随上传意图保存，未知响应时使用同一个值。

```ts
async function importAttachment(projectId: string, file: File, requestId: string) {
  if (file.size > 20 * 1024 * 1024) throw new Error('附件不能超过 20 MiB');
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 16384)
    binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return api.call(
    'artifacts.import_file',
    {
      project_id: projectId,
      name: file.name,
      mime_type: file.type || 'application/octet-stream',
      data_base64: btoa(binary),
    },
    { requestId },
  );
}

// 界面在首次提交前创建并保留 intent，id 使用 crypto.randomUUID()。
// 网络结果未知时保留它及原文件，不创建另一套 ID。
async function startImageSession(
  file: File,
  intent: { id: string; projectId: string; profileId: string; profileRevision: number },
) {
  const image = await importAttachment(intent.projectId, file, intent.id + '_image');
  const grant = await api.call(
    'grants.issue',
    {
      project_id: intent.projectId,
      session_id: intent.id,
      modes: ['read'],
      artifact_ids: [image.id],
    },
    { requestId: intent.id + '_grant' },
  );
  return api.call(
    'sessions.create',
    {
      id: intent.id,
      project_id: intent.projectId,
      grant_id: grant.id,
      agent_profile_id: intent.profileId,
      expected_profile_revision: intent.profileRevision,
      prompt: '请依据图片说明页面的布局、颜色和字体层级。',
      attachments: [{ artifact_id: image.id }],
      idempotency_key: intent.id,
    },
    { requestId: intent.id + '_session' },
  );
}
```

每张附件必须属于同一项目，并被当前会话 grant 的 `artifact_ids` 显式授权；启动前重新核验授权和产物完整性。Claude、Codex、DSH 已分别接入各自原生图片输入格式，不是把 base64 当普通文本发给模型。是否真正支持视觉仍取决于所选模型，必须另做真实看图验证。事件仅保留图片元数据，图片本身存入私有产物文件。

公开网页 `visual_capture` 返回渲染后的图片块，使用 grant 的明确 `visual_origins`，并非仅限 Belay；本地开发页 `browser_screenshot` 使用独立 `browser_ids` 授权。前者每次最多 3 帧，后者每次 1 帧；可以再次调用查看其他位置，仍受每次大小及会话输出预算约束，不是视频或无限连续录屏。不要把 `artifacts.read` 的文本/base64 分页当成模型已经看到了图片。完整说明见 [VISUAL_BROWSER.md](VISUAL_BROWSER.md)。

## 6. 尚未完成与验收边界

已交付的是后端接口、档案持久化、适配器及 SDK，不包括新的 GUI 配置页面。前端仍需实现配置/节点选择、表单草稿和冲突处理、图片选择/预览/授权、能力状态及明确错误反馈；不要给未验证能力填“已连接/已通过”。

路径级项目权限、原生 Skill/插件安装器、远端 MCP 连接器进程托管、各 Agent 向用户提问的统一流程，以及跨 Agent/模型/本地与远端的完整真实模型验收矩阵仍未完成。版本化 Skill 资源、本机 STDIO/HTTP MCP 连接器及作用域绑定已在扩展后端实现。凭据保险库/模型账号管理不属于当前工作台交付范围；只使用节点本地凭据引用。CLI 所能配置的所有原生功能并没有全部开放，不通过任意参数绕过权限。

首批档案功能的历史全量报告为 `passed`：131/131 自动化测试通过。历史本地证据未随源码分发，不能拿历史报告替代当前代码验证。当前源码的构建与验证步骤见 [README](../README.md#development-and-validation)；这些步骤不是已通过的验收结果，模拟和无模型测试也不能升级成真实模型或远端部署验收。

上游接口参考：[Claude Code 非交互运行](https://code.claude.com/docs/en/headless)、[DSH SDK](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/sdk/README.md)、[DSH MCP](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/mcp/README.md)。上游产品的完整能力不等于本工作站已开放的能力，接入以本文及当前 Schema 为准。

## 已安装版本更新后的程序定位

本地 Codex 的模型目录、额度读取、启动预览与新一轮会话共用程序定位规则。记录的 `%LOCALAPPDATA%/OpenAI/Codex/bin/<版本目录>/codex.exe` 已被更新移除时，只在同一安装根下选择唯一有效候选，或 PATH 精确指向的有效候选；现存程序路径、任意自定义路径、脚本包装器及远端路径不自动替换。候选不明确时保留错误，不能猜测使用另一个安装或账号。

模型目录缓存包含实际程序路径和文件版本元数据，程序更新后重新读取模型。会话保留原来的历史运行快照，仅当已验证的运行配置除同一安装内程序位置外一致时允许继续；账号引用、节点、权限及扩展约束保持原有验证。检测和模型目录查询不调用模型，也不安装或升级 Agent。

## 按设备自动发现 Agent（2026-10-30）

登记界面按所选本机或服务器自动发现 Agent，结果逐步显示；切换产品只过滤已有结果。选择结果后沿用加载、测试、登记流程，不自动注册或调用模型。服务器连接成功后可在后台预先发现，后续表单复用同一扫描。一个表单关闭只取消自己的订阅，不中断其他页面正在使用的扫描。

发现来源包括 PATH、已登记入口、包管理器安装位置、项目及相邻项目、package.json 的 bin/workspaces、pnpm workspace，以及 Windows 的运行程序、快捷方式和安装记录。源码项目缺少编译入口时显示待准备，不能误报未安装。只有文件名或包元数据的发现结果不等于程序、认证或模型调用已经通过验证。

- `agent_profiles.discovery.start`：`node_id`（省略为 `local`）、可选 `providers`、`additional_directories`、`search: standard | expanded`、`refresh`；立即返回扫描任务。
- `agent_profiles.discovery.get`：按 `scan_id` 读取状态和已发现结果。
- `agent_profiles.discovery.cancel`：停止该调用者的扫描订阅。
- 旧 `agent_profiles.discover` 仍支持等待完整响应，同时支持 `node_id`。

任务状态为 `running/completed/cancelled/failed`。`report.scan.complete` 单独表示本次范围是否检查完整；节点断线、不可读取位置、取消和确实未发现是不同结果。缓存只作立即展示，新的扫描仍复查安装元数据。服务器身份或执行用户改变时，旧任务结果失效，不能用于新设备。

没有目录数、候选数或整轮扫描时间的硬上限。采用后台异步遍历、目录缓存、进度合并、SSH 增量传输和短批事务控制负载。标准搜索以安装线索为范围；扩大搜索增加目录深度，达到范围边缘会标明未完全覆盖，用户仍可选择任意更具体的目录继续查找。本地文件夹选择和显式 UNC 路径均保留，补充目录按设备身份持久保存。

远端通过已有 SSH 连接运行随应用打包的发现器，按节点配置的实际执行用户及其 home 扫描，无需再次安装发现服务。包元数据版本、稳定安装身份和上次版本用于标记更新；原生 launcher 和稳定包入口尽量保持稳定路径。任意搬迁安装或多个来源无法确定时，不擅自把已有档案切到另一个程序或账号。

## 软件更新与旧会话续接（2026-10-30）

运行快照新增独立的 `resume_compatibility.version = 1`，历史 `runtime_hash` 和聊天内容不重写。比较先验证原快照，再迁移已知默认值、可选字段序列化差异和环境引用顺序；未来执行字段必须显式加入迁移规则，不能默默忽略。原有 Codex 同安装更新路径恢复继续适用，但不能绕过未知兼容版本或损坏快照。

DSH 在模型启动前采集实际选用的通道、模型、协议、地址、请求头、凭据引用及生效运行参数的摘要。增加未使用的通道、未选模型或修改显示名称，以及被会话显式覆盖的默认参数，不再打断原上下文。新增未使用通道的凭据引用也不改变本轮有效环境。真正改变地址、账号引用、执行程序、运行节点、权限或当前模型能力时仍需确认配置。

旧 DSH 会话没有语义摘要时，使用只读配置或 Crossnode 已生成的历史配置精确重算旧 `provider_sha256`，证明旧、新调用设置相同后自动续接。迁移凭据保存在独立 `session_resume_compatibility` 表中，原执行快照和原生会话编号保持不变；再次重启可复用已验证的迁移记录。无法证明旧设置时不会伪造兼容或清空历史。

远端在真实执行用户下运行随包提供的检查器，支持 Node 18；只返回摘要和环境变量名称，不返回密钥值。兼容检查支持取消，在任何模型请求之前完成。`AGENT_PROFILE_CHANGED` 表示本次配置检查未通过，不等于旧原生上下文已丢失：前端允许先重试续接，新上下文由用户明确选择，软件不会自动重发上次消息。

## 新建 Agent 时选择角色动画

添加页面的“角色与动画”读取素材库中已保存、未归档的动画套装。默认不创建成员级绑定，继续继承产品、全局或内置角色；用户选择任意套装后，仅为新建的成员建立绑定，不限制 Agent 产品类型。名称修改、程序加载及切换高级设置不会清除显式选择。素材导入和状态编排仍使用“设置 → 角色与动画”，取消添加不会保存草稿选择。

`agent_profiles.create` 兼容可选 `animation: { pack_id, pack_revision }`。档案与动画绑定在同一事务中提交，素材包无效时一起回滚；返回的 Agent 配置中不包含动画字段，因此不改变模型、测试或原生续接指纹。绑定固定所选版本，后续更新套装不会静默替换已绑定版本。若登记命中已有 Agent，仅返回已有档案，不能用新建草稿覆盖其动画。
