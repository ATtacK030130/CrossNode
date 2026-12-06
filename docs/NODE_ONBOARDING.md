# 远端节点自动接入与环境初始化

## Windows 远端节点

接入向导中选择「Windows」，填写目标电脑的 SSH 地址（可使用 Tailscale 的 `100.x.x.x` 地址）、端口和 Windows 登录用户名。目标电脑需要运行 OpenSSH Server，并允许当前设备访问该端口；首次连接时通过独立渠道核对 SSH 主机指纹。Windows 节点使用登录用户运行，不通过 Linux 的 `runuser` 切换账号。

目标机需预先安装可通过该 SSH 用户的 PATH 找到的 Node.js 18 或更新版本。向导检查已有运行环境，需初始化时先展示具体变更；组件写入该账号的私有目录并校验完整性。路径使用 `C:/...` 形式，界面接受反斜杠并在提交前转换；空格与中文可保留。Windows SSH 默认 CMD 和配置为 PowerShell 的情况均使用 PowerShell 编码命令，不修改目标机器的默认 Shell。

Windows 的文件访问检查使用 ACL，而不是 Linux 的权限位。Agent 程序及账号仍需在目标节点上单独配置；建立 SSH 连接或准备桥接组件不等于 Agent 账号或模型已经可用。Windows 异常断线后的进程恢复能力需要单独验证，不沿用 Linux 的恢复结论。

2026-10-25。Owner 后端能力；前端由 Claude 接入。目标：用户提供已知的 SSH 信息后，由软件完成探测、安装、验证和登记，不要求用户登录服务器手工配置 Crossnode 环境。

## 用户流程与产品边界

基础输入只有名称（可选）、IP/域名、端口、SSH用户名及登录认证。默认密码方式；选择密钥方式才出现本机私钥文件选择及可选口令。节点ID由软件生成；执行用户、额外检测目录属于可选设置，普通流程不要求填写指纹、Node路径、运行目录、Claude路径。

1. 连接服务器前自动获取主机身份。已认识的身份可继续，首次连接显示服务器地址与身份确认，身份变化显示独立确认，详情可展示指纹。不再让用户执行ssh-keyscan或按格式手填SHA256。
2. 使用确认的指纹进行SSH认证，检查系统、实际运行账号、Node与Agent路径、标准安装位置和已有登记记录。
3. 兼容组件直接复用。新服务器展示初始化摘要，用户确认后，软件自动准备私有目录、按需安装私有Node、上传并校验组件、检查运行时与MCP脚本语法。用户不用执行安装命令。
4. 初始化ready后，前端自动完成finish登记与连接；已有相同服务器/账号的节点复用原ID，配置有变化时展示差异，确认后按修订更新。无需让用户再次填写路径或输入同一密码。

Crossnode当前架构由本地连接服务持有授权、SSH隧道和本地项目执行权限。远端需要轻量桥接运行环境，不要求预装整套常驻“Crossnode服务端”。初始化不会签发本地项目权限或调用真实模型。

Agent的登录/API、模型和扩展仍由原生Agent配置管理。节点可以在尚未安装Agent时登记，模型功能显示未就绪；不把“Node和桥接组件已准备”当作“Claude账号可用”。发现现有CLI时自动带入路径，后续用已有草稿模型测试接口验证。

## Owner接口

能力：`features.guided_node_onboarding`、`features.node_auto_environment_setup`。参数真源：management-api.schema.json、SDK。

```ts
const identity = await client.call('nodes.onboarding.host_key', {host, port: 22});
// 首次/变更身份的确认由界面展示并收集；known可直接继续。
const id = crypto.randomUUID();
await client.call('nodes.onboarding.start', {
  id, host_probe_id: identity.id,
  confirmed_fingerprint: identity.fingerprint,
  confirm_host_identity: true,
  // 只有界面明确确认身份变化后才提交 confirm_host_key_change:true。
  username, credentials: {password}, remember_credentials: true,
});
const state = await client.call('nodes.onboarding.get', {id});
// needs_setup时展示plan。用户确认“自动初始化”后：
await client.call('nodes.onboarding.prepare', {
  id, expected_plan_hash: state.plan_hash!,
  confirm_remote_changes: true, install_node: state.plan!.requires_node,
});
// 继续查询；ready后自动登记，不再显示技术字段表单。
await client.call('nodes.onboarding.finish', {id, expected_plan_hash: state.plan_hash!});
// 用户取消：
await client.call('nodes.onboarding.cancel', {id});
```

`start`和`prepare`立即返回当前记录，随后get轮询。参数中的id/指纹/plan_hash由软件维护，用户不用填写。认证请求中的密码不写入浏览器localStorage、持久托盘、日志或重放内容。

### 状态与记录

- connecting/detecting：SSH认证、环境检查；没有远端安装写入。
- needs_setup：需要准备环境。plan说明复用/安装/并行修复、目录、所需组件、能否自动安装Node。
- preparing：自动下载、上传、安装和验证；不显示虚构百分比。
- ready：当前接入会话的环境准备成功；尚未登记到主节点目录。
- registered：登记/复用完成，node_id为最终节点。相同finish重放返回原结果。
- failed：明确失败，reason为固定错误码。
- unknown：安装/登记可能已有影响但结果未确认，读取原记录并重新检查，不自动重复写入。
- cancelled：安装写入前取消。

记录包含inspection、已检查目录、installations、plan/plan_hash、configuration草稿、创建目录、已登记节点ID及认证保存结果。configuration里的路径在needs_setup时只是待建立的配置，不能显示为已经可用。

## 已安装、未安装和不知道是否安装

检测当前用户标准位置、注册过的同身份运行目录、`~/.local/share`下有界Crossnode候选目录，以及用户可选的额外位置；不会全盘扫描，不读Agent登录文件或任意项目内容。

| 检测结果 | 自动处理 |
| --- | --- |
| compatible | 清单协议、组件摘要和当前文件相符，Node可用，直接复用，无上传 |
| 未在已检查位置发现组件 | 提供自动初始化；缺Node时一并准备 |
| different_version / incomplete | 先复核暂存清单、实际文件摘要和运行时；完整则复用，不完整时复用已验证 Node，在新私有目录补齐组件，保留原安装 |
| legacy | 识别旧桥接文件，保留旧目录并准备独立兼容环境 |
| unrecognized / unsafe / unreadable | 说明没有确认该目录可用，不覆盖；提供可检查的独立目录或明确失败原因 |
| 本机已有同服务器、登录/运行用户记录 | 使用原节点ID；字段变动须expected_revision/update_existing确认，不静默覆盖 |

检测范围有限，文案应为“未在这些位置发现”，不能宣称任意路径下都不存在Crossnode。用户忘记是否安装过时不需要先做判断，始终从检测开始。

已有节点更新例：finish补充`existing_node_id`、`expected_revision`和`update_existing:true`。更换服务器身份另须start时明确确认。连接中或有活动任务时仍保留原节点BUSY规则，不能为了向导自动断开或切换账号。

## 自动安装的实际范围

Linux 远端已有可用 Node 18+ 时复用；缺少或已有 Node 不可用时可自动安装 Node 24 的私有运行时，支持 x64/arm64、glibc 2.28+，不要求服务器预装 tar/gzip。Windows 远端当前需要预先安装 Node 18+，不会使用 Linux 私有 Node 安装流程。其他不支持的系统、架构或 libc 明确报告原因，不伪造安装成功。

缺失 Node 时，优先由服务器通过 HTTPS 从 nodejs.org 下载官方 Node 24，按官方 SHASUMS256 校验后仅提取精确命名的 bin/node，验证可执行版本。服务器缺少下载工具或无法下载时，再由本机已校验缓存上传；本机也无法读取发行信息时，可从服务器获取官方校验清单。不会执行安装脚本、安装 npm 或替换系统 Node。组件文件与 Node 均优先在服务器计算 SHA256，缺少哈希工具时才回读校验。验证边界是官方 HTTPS 来源和摘要，不宣称 GPG 签名验证。

组件清单包含product/protocol/installation_id/state/bundle_hash/文件摘要以及私有Node摘要。上传采用新目录、新文件和读回校验，检查符号链接、目标占用、权限与实际运行用户；已有目录不会被原地覆盖。安装中断保留创建目录和未知结果，重新检查后可识别完整/不完整安装，不自动执行递归删除。下载失败但尚未改动服务器时，可按原计划重试；取消后迟到的下载结果不会恢复已取消流程，关闭后端会等待这些任务完成收尾。

原生Agent配置和账号不属于本次基础环境安装。Agent CLI探测不发起模型回合，不会自动复制登录数据、安装用户插件或创建Agent档案。

## 身份、凭据与恢复

获取SSH主机公钥不需要发送密码，但获取到公钥不等于独立证明了服务器身份；首次确认后才允许发送认证，连接时再次固定指纹，变化直接拒绝。已有本机节点或known_hosts用于身份比对，不自动改写known_hosts。known_hosts中显式revoked的密钥禁止连接，不能用首次确认或身份变化确认绕过。

认证仅在接入会话内存保存，空闲15分钟后释放；实际传输或步骤进展会续期，重复状态轮询不会续期。最多2个并发接入；未选择记住时，环境检查完成即释放密码引用。对于已登记且身份一致的唯一节点，未输入认证时默认复用本机已保存认证，可传use_saved_credentials:false禁用；不会因地址相同而复用另一身份或账号的凭据。选择记住后，完成登记时调用现有DPAPI库保存；保存失败仍返回已登记/已连接，并明确credential_save.saved:false。重启时未完成接入转unknown，凭据不落入记录、备份或日志。

取消/关闭只释放本次私有SSH/SFTP资源；finish可移交已验证SSH连接给正式节点，不重复认证。主节点ID、修订、已有授权撤销和会话身份检查保持原语义。没有项目授权、模型调用或登录可用性的隐式推导。

隔离浏览器验收环境拒绝这六个接口，防止验收页面真实扫描/安装服务器。新手向导应区分验收范围限制、平台不支持、SSH失败和初始化失败，不能把列表读取失败显示为“服务器没安装”。

## 验证边界

专项覆盖真实本地SSH密钥交换/认证/SFTP协议、合成Linux文件系统与固定命令应答、全新/缺Node/旧版/损坏/兼容环境、目录冲突、指纹变化、取消、重启unknown、认证保存失败、官方来源/摘要下载分支和Owner HTTP范围。模拟响应不等同真实Linux上的安装验收。

本轮没有连接截图中的198.51.100.14，也未在用户服务器安装组件、调用模型、改前端或重启活动服务。新后端需在合适时机重新加载，向导需要Claude接入。

最终全量 `npm run verify` 为373/373通过，0失败/跳过；原生/工作台/远端构建、管理契约导出、类型检查和本地MCP demo均通过。报告：`.crossnode/verification-1792927405794/report.json`。其中新增26项为本功能与关联运行时验证；中间372/373的Owner用例调用错误已修复，原失败报告保留。管理方法162，Agent工具35。后端/SDK/契约/bundle与本文共24项同步到Claude独立工作区，44个前端文件未修改，独立类型检查通过；同步证据：`.crossnode/node-onboarding-sync-1792924359870/`。

## Claude前端接入要求

使用当前独立工作区，先检查两个能力标志。保留原有高级节点编辑，增加面向首次用户的接入流程；基本信息提交后由软件生成编号、探测身份与环境，不再让用户判断是否安装过。IP、端口、账号和认证是输入；指纹、目录、Node与CLI位置是检测结果。选择密码登录时不出现必填私钥路径。

兼容环境自动进入登记；需要环境时展示即将修改的范围，用户点击初始化后自动执行prepare并查询进度，ready后接finish。不增加手工复制命令的正常步骤。已保存的同身份认证可复用；已有节点需要更新时，保留ID并展示差异/修订确认。状态未知时读取原id，不因超时另起安装；对比plan_hash失效时重新检测。

验收时分别记录：首次身份确认、已知/变化/撤销身份、全新服务器、没有Node、已装兼容组件、旧版/损坏组件、用户不知道是否安装、同一节点重复接入、下载重试、取消和未知恢复。隔离浏览器只能检查界面与范围拒绝，不能冒充真实服务器安装验收。真实服务器安装按用户当次选择的目标和初始化确认执行，不能自动把截图地址当测试服务器。

参考：[Node.js官方发行](https://nodejs.org/en/download)、[OpenBSD主机公钥采集说明](https://man.openbsd.org/ssh-keyscan.1)。

## 2026-10-30 下载复用与中断恢复更新

- 本机缓存位于 Windows 的 %LOCALAPPDATA%/Crossnode/cache/node（Linux 使用 XDG 缓存目录），按版本、架构和摘要区分；注册结束后保留，不按服务器重复下载。复用前重新核验 SHA256，损坏缓存重新获取。临时下载仅校验成功后发布，取消或失败不留下可用缓存假象。并行接入共享下载，一个请求取消不影响其他等待者。
- 元数据单独缓存，弱网时可使用已验证的发行信息；归档流式落盘、异步提取，不同步展开整份归档到内存。
- 完整安装通过暂存清单和实际文件验证后可以直接复用，避免仅凭 installing 标签就反复新建目录。只有 Node 完整时可独立复用它，桥接组件需要升级不必重装 Node。所有复用仍检查实际版本、摘要与脚本语法。
- 新安装分阶段保存 installing / node / ready 清单；最后一次重命名发布就绪清单，断线后仍可识别已完成部分。旧版两次重命名留下的暂存清单也纳入复核。
- ready 后登记冲突只刷新登记记录和节点差异；不会重新安装。重新连接检查时保留上一次实际目录。下载完成、环境 ready、登记 registered 是三个不同阶段，前端不再用拿到安装包信息判定 Node 已安装。
- 本轮验证使用隔离 HTTP/SSH/SFTP 和浏览器夹具；没有再次在用户服务器执行安装。历史验证记录属于各自日期，不等同本次真实服务器验收。

### 2026-10-30 慢链路与闪退修复

本机记录确认两次失败都发生在约 2 MiB 的 crossnode-claude-fork.mjs 回读校验，固定 15 秒超时后，SSH ReadStream 连续报告 No response from server 导致未处理错误退出。现已取消 8 MiB 的服务器哈希门槛，所有初始化文件优先远端 SHA256；没有哈希工具才回读。回读采用有进展续期的空闲超时，并保留流/子系统错误监听直到关闭。

上传使用独占文件句柄，最多 32 个 32 KiB 分块在途；这是内存/请求窗口，不是每秒带宽限制。仅服务器确认写入后增长进度，等待文件关闭确认后才验证。取消、写入失败、迟到回调和断线均停止新请求，保留部分安装供后续检查，不改变已存在文件。

独立子进程回归验证迟到重复错误不会使进程崩溃；SSH/SFTP夹具验证约2MiB组件校验不再传回文件正文、无哈希工具回退，以及安装/取消/复用语义。网络实际吞吐仍取决于链路和服务器，本轮未用用户服务器进行测速或再次安装。
