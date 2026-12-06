# 节点登记：先SSH登录，再选择执行用户

后续统一清单：见 [CNS 服务器安装清单与无本地历史登记](CNS_INSTALLATION_MANIFEST_20261113.md)。完成清单补写后，其他客户端可直接发现原安装，不再要求本地历史记录；下文早期识别限制作为修复过程记录保留。

2026-11-13。源码统一位于 D:/PythonCode/Agent/work。

## 用户流程

服务器地址和SSH登录信息 → 核对服务器身份 → 登录成功后读取账户 → 选择执行用户 → 检查该用户环境 → 确认需要的初始化 → 登记完成。

SSH登录用户与执行用户分别保存。root密码只用于root SSH认证；选dev之后复用这条连接切换为dev运行，后续CNS、Node及Agent检测与准备跟随dev的HOME。不会要求把root密码用于dev，也不会复制root下的Agent认证。

普通账户优先展示，系统账户可展开查看，服务器返回的账户不会仅因UID低或属于sudo组被新流程隐藏/禁止。非root SSH身份只可选择自身；现有Windows入口仍使用SSH登录用户。用户显式选root时展示Claude bypass限制，作为执行账户仍可选择，不把某个Agent的限制扩大成节点通用禁令。

没有适合的普通账户且不存在crossnode时推荐“创建crossnode用户”。选择阶段只读取与生成计划，只有用户确认初始化后才创建普通用户和主目录；若同名账户已存在或期间出现，则不覆盖、修改或擅自采纳它。已有crossnode时显示原账户，不再显示无效的同名创建选项。

## 实现

- `nodes.onboarding.start`增加可选`choose_execution_user`。新UI启用，旧API缺省行为保持兼容。
- 登录后状态`choosing_user`，返回username/UID/home/shell、显示分类与可选择性。通过`getent passwd`或passwd文件读取公开字段，不读取shadow或传输密码字段。
- `nodes.onboarding.select_user`沿原已认证SSH连接继续，不重新登录。检查前重新核对所选用户的UID/HOME；未开始初始化前可返回更换用户，旧计划立即失效。
- 目标环境检测先解析所选账户HOME，并优先目标用户自己的常见工具路径及系统目录，避免继承root PATH误发现另一账户的CLI。
- 同服务器、端口、指纹、SSH用户及执行用户的历史配置只作为旧目录搜索候选，仍走现有文件/manifest/权限核验；不复活已删除node ID、不迁移旧会话或认证。
- 旧轮询结果不会覆盖新选择；未知选择回执只查询原登记记录。重选后旧SFTP迟到错误不能使新选择失败，真实当前连接错误仍正确终止。
- 凭据始终按SSH登录身份使用，在最终选定执行身份的节点绑定下保存；CNS就绪准备及连接转移沿既有实现。

## 验证

- 后端新旧SSH登记、API和Windows相关63项通过；最后UID/HOME变化、旧SFTP错误隔离3项通过。
- 新用户选择真实浏览器7项、旧恢复界面8项通过。根线程最后UI/API组合8项通过，相关前端lint无错误/告警，TypeScript检查通过。
- 综合98项初次有1个新测试在推荐选择effect提交前立即读取checked值而失败；测试改为等待真实radio选择已显示，未增超时、未改业务默认规则。其它97项证据保留，受影响UI最终用例重新通过。各组合有交叉，不累加总用例数。
- 独立审查7项针对性回归通过，涵盖原用户、创建时机、历史目录和重选故障。
- 美5区真实服务器只读验证：root SSH认证后枚举38个账户，再通过相同连接以dev运行production inspection脚本，确认UID1000、HOME=/home/dev、Claude路径=/home/dev/.local/bin/claude。两次读取，无用户创建/安装/模型调用。未重新登记或改变该服务器节点。
- 美9区原节点删除后，其旧保存凭据已被清理；本轮未另取用户密码或写服务器。该节点的新实际登记由用户在新流程中输入root登录信息后选择dev。

证据：`.scratch/onboarding-user-selection-20261113/`、`.scratch/onboarding-user-backend-regression.log`、`.scratch/onboarding-user-reselection-final.log`、`.scratch/onboarding-user-ui-selection-final.log`、`.scratch/onboarding-user-independent-review.log`。截图 `.scratch/onboarding-user-selection-ui/root-dev-selection.png`。

源码、构建产物、运行中的应用分别验证；未自动重启用户应用或替用户选择/创建服务器账户。

构建：2026-11-13 16:44（Asia/Shanghai）前端、远端组件、Host与Windows桌面release全部完成，桌面编译退出码0（3m10s），已直接更新dist/native/crossnode-desktop.exe，无待替换pending文件。需要重新打开Crossnode加载本组登记流程。

## 后续修复：识别 dev 下已有的 CNS

用户重新登记美9区时，发现旧目录被显示为“不是 Crossnode”、已有私有 Node 未识别。真实服务器核实：旧目录存在，Node v24.22.2 可以以 dev 执行；组件实际位于 `runtime-bundles/<内容摘要>/`，会话位于 `runtime-dev/`。旧检查只认识顶层安装标记和 `crossnode-mcp.mjs`，漏掉了这套现有 CNS 布局。这不是服务器卸载或 dev 选择失败。

- 在精确匹配服务器、指纹、SSH 身份和执行身份的历史登记目录中，补充只读检查私有 Node 和内容寻址组件；核对目录、执行身份及组件摘要，不依赖并不存在的安装标记。
- 检出后保留原 `remote_root`、`remote_node` 和 Agent 路径，生成 `update_runtime` 计划。用户确认后复用现有组件准备流程，按需更新组件；不重新安装 Node、不另建安装根目录、不搬迁会话或认证。
- CNS 控制连接、组件校验和最终登记接管统一使用实际 bundle 目录，不把基础目录误当组件目录；检查阶段不调用准备回调。缺少准备服务时不会宣称已就绪。
- 前端显示“已找到现有 CNS / 检查并更新 CNS”和已验证的 Node 版本，移除这条路径上误导性的全新安装说明。原安装修复路径保留。

验证：136 项相关回归全部通过，覆盖新旧登记、用户选择、恢复、现有 CNS 发现、组件复用和运行目录；最终 TypeScript 检查通过。浏览器测试包含该布局从计划到就绪的状态和文案。

美9区真实只读验证通过：生产 `NodeOnboarding` 使用内存数据库和同机历史配置，以 root 登录、dev 检查，返回原目录和 `update_runtime`，`requires_node:false`、`remote_changes:false`、准备回调调用次数 0。没有修改生产登记数据、安装远端组件、调用模型或触碰会话文件。证据位于 `.scratch/onboarding-cns-reuse-20261113/`，界面截图位于 `.scratch/cns-reuse-ui-20261113/`。

当前向导中旧版生成的安装计划不会自动变成新计划；加载新版 Host 后需重新检查，随后由用户确认准备和登记。

修复构建：前端、Host 与 Windows release 构建全部通过（桌面编译 1m38s）。运行中的 Host 仍是 16:46 启动的旧进程，桌面更新已暂存 `dist/native/crossnode-desktop.pending.exe`，正常退出并从快捷方式重新打开后生效。最终相关前端 lint 通过；未代用户重启或确认旧计划。
