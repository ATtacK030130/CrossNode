# Crossnode 前端优化交接：用户截图与接口遗漏

日期：2026-10-25。本文记录用户明确提出的问题、后端处理与前端验收条件。四张PNG为用户原始截图，未经修改；截图反映提交时的界面，不证明当前构建仍然相同。图片与本文一起交付。

## 工作边界

用户要求 Codex 负责后端与桌面壳能力，Claude 负责前端。保留当前独立前端工作区，避免覆盖原项目或他人的修改；本轮没有修改前端组件、CSS或布局。以下是功能与验收要求，没有规定新的配色或构图。遵守用户既有设计方法文档及明确审美偏好。

本地独立前端：`<LOCALAPPDATA>/Packages/OpenAI.Codex_2p2nqsd0c76g0/LocalCache/Local/CrossnodeWorkstation/connections/redesign-043065ff-a74a-44e4-92bb-7d4db487de66/project`。通过 Crossnode 操作本地项目；不要改为编辑服务器上不存在的前端副本。

## 1. 服务器缺少基础硬件与实时占用

用户原话：希望显示服务器CPU、内存、硬盘等基础硬件信息，以及实时监控占用。

![用户截图1：节点信息卡，缺少硬件与占用](frontend-review-20261025/01-node.png)

**后端已补：** `nodes.telemetry.get/history`，能力 `features.node_hardware_telemetry`。包括CPU型号、逻辑处理器、频率与区间占用，Linux内存/交换空间，磁盘文件系统容量/可用/已用，采样时间、缓存/失败/断连状态和有界历史。完整字段与轮询说明见 `docs/NODE_TELEMETRY.md`。

**Claude待接入：** 在节点相关交互中展示实际采集数据。可见时每5秒请求，隐藏时停止；显示当前节点、采样时间与缓存/断线/失败；null不显示为0。历史空缺不能画成连续监控。不要根据档案名称“4H8G”推断实际硬件。

**同图的认证文案也过时：** 当前卡片“每次连接时输入密码”不能作为是否保存认证的依据。调用 `nodes.credentials.status` 展示本机真实状态；连接时提供本机加密保存选项并传 `remember_credentials:true`；下次无明文输入可复用，提供忘记认证交互。saved不等于已连接，也不证明密码仍有效。详见 `docs/AGENT_DISCOVERY_AND_SSH_AUTH.md`。

## 2. 页面深色，但App原生边框/标题栏仍浅色

![用户截图2：深色页面与浅色标题栏不一致](frontend-review-20261025/02-window-theme.png)

**后端/桌面壳已补：** 新EXE观察根元素的 `data-theme='dark|light|auto'` 并同步原生窗口主题，auto随系统。支持可选 `window.crossnodeDesktop.setTheme()`；仅向精确Owner回环来源授权设置主题。暗/浅色切换通过独立原生窗口集成检查。

**Claude待核对：** 当前前端已有 `document.documentElement.dataset.theme`，继续保证页面主题切换与自动模式准确设置该属性。普通浏览器没有桌面桥接时正常工作；不要把HTML内部容器加深当作原生标题栏已修复。新EXE需重启App后加载；当前旧进程不会热更新。实际深、浅、自动模式均应在桌面端验收。

## 3. 项目选择器观感廉价

![用户截图3：当前项目下拉选项](frontend-review-20261025/03-project-selector.png)

**责任：前端。** 截图中的下拉展开层、选项、焦点反馈和整体主题缺乏一致性。用户要求提升组件质感，不接受只改颜色后声称完成。具体视觉方案由Claude自主设计；保留清晰的项目名称、选中项、键盘操作、焦点与展开状态，核对深浅主题、窄屏和原生WebView中的真实效果。不需要为此新增后端接口。

## 4. Agent登记缺少已完成后端功能的交互

![用户截图4：Agent登记表单没有发现与测试入口](frontend-review-20261025/04-agent-form.png)

**后端已完成，Claude待接入：**

| 需求 | 接口与正确语义 |
| --- | --- |
| 先自动识别本地Agent，再让用户手填 | `agent_profiles.discover`；选择候选后用 profile_draft填表；仅manual_input_required时提示未发现需手动输入，可指定目录重新发现；不自动创建档案 |
| 未保存草稿也可检查 | `agent_profiles.test.start/get/cancel`；提交当前表单，不必先登记 |
| 确认真正能调用服务器Claude | inference模式，明确提示使用原生账号/API额度并传confirm_model_call:true；只有succeeded、model_response_verified且非stale才能显示模型测试通过 |
| 远端可执行路径留空 | 返回resolved_executable/executable_source/execution_user，展示实际继承节点路径与执行用户；不能让用户靠猜，也不能只显示placeholder就认为已检测 |
| CLI检查与模型调用分开 | configuration默认只做CLI检查；SSH已连、版本可读、保存成功、CLI退出0都不等于真实模型可用 |
| 表单变化与重试 | 表单变化后旧结果立即失效；结果未知先按原测试编号查询，不生成新编号重放模型；支持取消、等待、超时和固定错误码 |
| SSH认证保存与忘记 | `nodes.credentials.status/forget`、nodes.connect的remember_credentials/use_saved_credentials；不要把密码存localStorage，不从后端获取明文 |

完整契约为 `docs/AGENT_CONNECTION_TESTS.md`、`docs/AGENT_DISCOVERY_AND_SSH_AUTH.md`，参数与DTO真源为SDK和生成Schema。保留账号/API在Agent原生环境配置的产品边界，不新增工作台登录/密钥管理表单。

截图底部的旧提示“保存后可在诊断里做不调用模型的检查”仍可说明保存行为，但不能替代用户要求的保存前测试和真实调用入口。

## 5. 顺便核对的已有契约遗漏

这是前端接入核对清单，不要求修改后端：SDK错误outcome与HTTP状态、connectionEvents的epoch/reset、sessions.list分页、browsers.list历史模式、系统能力只统计features内布尔项。相关说明见 `docs/FRONTEND_CONTRACT_FIXES_20261025.md`。新接口已同步不等于活动后端已载入；先看capabilities和实际错误，旧版本不支持时显示升级要求。

## 6. 交付与验收

1. 先读取本文、所列接口文档及当前SDK/Schema，确认实际工作区和后端版本。
2. 实现前端并通过check/build_frontend；保留原有幂等、审批、unknown、执行节点和权限边界。
3. 在接入的桌面/窄屏浏览器真实截图核对，不以编译代替视觉验收。截图无法读取时说明限制，不声称看过。
4. 只读监控可验证；真实模型测试、认证保存/忘记、断开节点属于实际操作，按用户当次交互意图执行，不能为了截图在后台自动调用。
5. 报告哪些仅代码完成、哪些真实联调、哪些仍待用户视觉验收。不要自动整合独立前端回原项目。

服务器中的交接目录仅是本文与截图及技术契约的副本，不含账号密码、令牌、项目源码或用户配置。PNG如需Claude原生Read工具，可在该工具可用时读取；当前Claude会话没有图片读取能力时，明确报告并按文中问题处理，不擅自扩大公网来源或权限。
