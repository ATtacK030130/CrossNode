# 会话终端与共用工具侧栏

默认打开本机终端；单 Agent 会话可选择该会话关联的远端节点，编队可选择成员关联的节点。已创建终端固定绑定自己的节点和账号，切换下拉选项不会更换既有 Shell 的机器。

## 交互与运行位置

- Terminal / Browser 共用主窗口内的会话侧栏，只由用户点击或快捷键打开；重启、切换会话和后台新增网页不会自动弹窗。`Ctrl+反引号` 在 Owner 页面切换终端；原生浏览器子页面获得焦点时，可使用工具栏入口切换。
- 支持多个终端、调整尺寸、Ctrl+C、复制、选区附加到对应聊天草稿。附加不自动发送，不覆盖原草稿，也不默认把终端历史注入模型。
- 本机 Windows 使用 ConPTY，默认 PowerShell 7，未安装则使用 Windows PowerShell。终端起始目录为项目目录；Owner API 可明确指定本机目录和已支持的 Shell。
- 远端使用已登记的 SSH 身份和执行账号的登录 Shell，初始进入该账号主目录。不把 Windows 项目路径或 Crossnode 临时目录当作远端项目目录。
- 远端连接复用认证与连接池；保持独立 PTY channel，关闭一个终端不关闭整台服务器连接。交互通道为控制操作保留容量。
- 此入口属于用户手动终端，不出现在 Agent MCP 工具列表中，不改变 Agent 权限。
- 打开侧栏优先复用该会话本机仍在运行的终端；只有点击加号才额外新建。重启导致的本机旧 Shell 在用户再次打开终端时可由全新 Shell 接替，旧输入不重放。正常退出、用户关闭、启动失败与远端断联不自动重启。
- 终端 ID 用于幂等和归属；显示编号只占用同一会话、同一机器当前活动终端的编号，历史关闭记录不参与累计。旧记录保留用于解释状态，不作为可重新连接的进程。

## 生命周期和流控

创建前用同一套 xterm 字体与 FitAddon 测量可见区域，将实际列数、行数随创建请求保存。重试沿用原尺寸，避免请求结果未确认时改变幂等参数。终端字体不继承页面的字距和字体特性；动态样式通过限定在 xterm 内的 nonce/CSSOM 生成，Owner 页面不开放任意 inline 样式。

这避免了固定 80 列启动后立即缩窄造成的 PowerShell 输入覆盖提示符。PowerShell 的目录列表会按真实窗口宽度自行换行；长提示符显示后再跨换行边界缩窄，仍可能遇到原生 PSReadLine 重绘旧坐标的问题，不通过注入清屏或回车掩盖它。

收起工具栏、切到 Browser、切换聊天均不结束 Shell。当前面板隐藏时，已挂载的仿真器继续处理输出与终端协议回应，不抢焦点或发送隐藏窗口尺寸。界面重新附着可恢复后端仍在运行的 PTY。

终端进程由后端持有。明确关闭终端、删除所属聊天、移除项目或退出工作台时回收相应进程。跨 SSH 断线和后端重启不承诺原 Shell 保活；恢复元数据并显示中断，绝不重放历史输入。未引入 tmux 或后台跨退出保活服务。

输出以 UTF-8 字节结束游标确认，跨 chunk 字符由 StringDecoder 处理；xterm 解析后才 ACK。活动视图积压通过高/低水位暂停和恢复 PTY 读取。每个终端保留最多 4 MiB 回放，已结束且无人查看的终端历史缓冲总量限制为 32 MiB。限制只作用于显示历史，不限制命令运行时间或终端总输出量；发生历史缺口时明确通知前端。

键盘和粘贴数据仅在当前连接中发送，带递增输入序号。长粘贴分块发送，后端写入后返回 input_ack；断线时不重发未确认输入。ACK 不代表命令已完成。输出流不逐块写入 React 状态、数据库或聊天上下文。

## Owner API

所有管理请求使用同源 Owner Cookie，包含 `project_id` 与 `target: {kind: conversation | team_conversation, id}`。

| 方法 | 参数 / 结果 |
| --- | --- |
| `terminals.targets` | 返回本机优先的关联机器列表，不因此发起远端连接 |
| `terminals.list` | 返回该会话的终端元数据 |
| `terminals.create` | `id`, 可选 `node_id`（默认 local）、`cols`, `rows`, `shell`, `cwd`；同一 id 幂等 |
| `terminals.ensure` | 同 create 参数；原子地复用活动终端，或创建一个默认终端。重复请求保持原结果，不因原 Shell 后来结束而再次启动 |
| `terminals.get` | `terminal_id` |
| `terminals.close` | `terminal_id`，结束指定终端 |
| `terminals.preview` | `terminal_id`, `id`（浏览器标签编号）, `url`；在对应机器解释 loopback 地址 |

双向流：`/api/v1/terminals/{id}/stream?project_id=...&target_kind=...&target_id=...&after=...&epoch=...`。握手必须携带准确 Origin 和 Owner Cookie，Agent 凭据不能使用。受限验收环境须单独允许 `terminals.input` 和 `terminals.resize`，只允许读取终端不等于允许输入。

服务端帧：`ready`, `output {epoch,seq,data}`, `state`, `input_ack {epoch,input_seq}`, `detached`, `error`。
客户端帧：`input {epoch,input_seq,data}`, `resize {cols,rows}`, `ack {seq}`。

重新附着会替换旧控制端，旧窗口不能继续发送输入；新连接不会沿用待发送输入队列。

## 开发服务预览

仅在用户点击终端链接时打开浏览器。支持明确的 HTTP/HTTPS loopback URL；远端 loopback 通过本机 `127.0.0.1` 的临时端口转发到该 SSH 节点，避免误打开本机同端口。公开网络链接仍走已有浏览器入口。

转发与终端、浏览器标签、会话、项目、节点和工作台生命周期关联；终端退出、关闭预览标签或删除会话时释放对应转发，打开浏览器失败也会释放本次新建转发。不将本地监听端口公开到局域网或公网。

## 构建与验收

`npm run build:native` 包含新的终端 helper 构建；也可单独运行 `node scripts/build-terminal.ts`。`dist/native/crossnode-terminal.json` 引用带内容哈希的 EXE，发布时必须同时携带二者。这样升级不会覆盖正在运行的旧 helper。

验收包括真实本机 ConPTY、Owner HTTP/WebSocket、仿真 SSH 协议及隔离前端测试。仿真 SSH 不等于已测试用户真实云服务器；未向模型发送测试消息。本机非 Windows 平台暂不提供本地 PTY helper，明确返回不支持。
