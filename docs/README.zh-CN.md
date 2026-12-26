<h1 align="center">Crossnode</h1>

<p align="center">
  <strong>两台机器，一个项目。</strong><br />
  Agent 跑在哪台机器，和代码在哪台机器，从此无关。<br />
  <sub>Claude&nbsp;Code · Codex · DeepSeek&nbsp;Harness · Antigravity · MiniMax&nbsp;Code · Grok · ZCode · Pi</sub>
</p>

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=zh#tour"><img src="assets/demo-zh.svg" width="118" height="42" alt="体验 42 秒交互式工作台演示" /></a>&nbsp;
  <a href="https://github.com/ATtacK030130/CrossNode/releases/latest"><img src="assets/download-zh.svg" width="108" height="42" alt="下载最新版 Crossnode" /></a>
</p>

<div align="center">

[**English**](../README.md) · [交互式官网](https://attack030130.github.io/CrossNode/?lang=zh) · [三种跨节点方式](#三种跨节点协作方式) · [成员档案卡](#成员档案卡与-agent-接入) · [插件](#插件) · [快速开始](#快速开始)

</div>

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=zh"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/hero-zh-dark.webp" />
    <img src="assets/hero-zh-light.webp" width="100%" alt="Crossnode 首屏：六张 3D 成员档案卡分列本机 win-local 与远端 linux-us 两翼，通过 MCP 汇聚到同一个执行节点工作区。" />
  </picture></a><br />
  <sub>柿色 = 本机节点（<code>win-local</code>）· 紫色 = 远端 SSH 节点（<code>linux-us</code>）· 通过 MCP 共同操作同一份项目工作区。</sub>
</p>

## 在一张工作台里打通本机与远端节点

现有多 Agent 工具大多困在单机里。Crossnode 把 **Agent 运行在哪台机器** 和 **代码、命令、预览服务在哪台机器执行** 彻底解耦——你可以让远端 Linux 服务器上的 Claude Code 和本机 Windows 上的 Codex / Antigravity 并排工作，在同一个窗口里改同一个项目。

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=zh#tour"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/tour-zh-dark.webp" />
    <img src="assets/tour-zh-light.webp" width="100%" alt="Crossnode 交互工作台演示：顶部常驻跨节点 MCP 路由条连接 linux-us 上的 Claude 与 win-local 上的 Codex，右侧实时预览富士山旅行手记。" />
  </picture></a><br />
  <sub><a href="https://attack030130.github.io/CrossNode/?lang=zh#tour"><strong>打开 42 秒交互式官网演示 ↗</strong></a> · 点击路由条中间的项目芯片，可在 <code>win-local</code> 与 <code>linux-us</code> 之间实时切换项目执行节点。</sub>
</p>

<details>
<summary><strong>分屏对话与跨节点 Swarm 并行协作</strong></summary>

在[分屏视图](https://attack030130.github.io/CrossNode/?lang=zh&scene=split#tour)中并排对照不同节点上的 Agent 进度（桌面端最多 4 窗格），或在 [Swarm 讨论板](https://attack030130.github.io/CrossNode/?lang=zh&scene=swarm#tour)里混合调度本机与多台远端节点的异构 Agent，共享目录或分配独立 Git Worktree 各自验证后合入。成员自己派出的子任务也会显示在讨论板上。

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=zh&amp;scene=split#tour"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/split-zh-dark.webp" />
    <img src="assets/split-zh-light.webp" width="100%" alt="分屏对话：左侧 linux-us 上的 Claude 与右侧 win-local 上的 Codex 并排协作同一份 field-notes 工作区。" />
  </picture></a>
</p>

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=zh&amp;scene=swarm#tour"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/swarm-zh-dark.webp" />
    <img src="assets/swarm-zh-light.webp" width="100%" alt="跨节点 Swarm 讨论板：展示分布在 win-local 与 linux-us 的成员在独立 Git Worktree 中并行开发与测试回执。" />
  </picture></a>
</p>

| 想做什么 | 怎么操作 |
| --- | --- |
| Agent 运行时补充要求或附件 | 直接按 **Enter** 发送文本、图片、音频、PDF、视频或任意文件。Agent 支持中途接收时会进入当前回合，否则自动排队，等这一轮结束再发。 |
| 修改或提前发出排队消息 | 输入框为空时按 **↑** 取回修改，按 **Ctrl+Enter** 全部立即发出，按 **Esc** 打断当前回复并发出。 |
| 查看剩余上下文与额度 | 状态环实时展示上下文占比，点开看缓存命中、输出速度与额度；输入 `/context` 看拆解。 |
| 引用文件夹或页面元素 | 直接在任务浏览器拾取页面元素，或点输入框 **+ → 添加文件夹**（Windows 支持拖入）。 |

</details>

## 三种跨节点协作方式

在 **设置 → 节点** 填写 SSH 主机信息、核对主机指纹并批准计划，Crossnode 会自动初始化或复用远端组件（CNS），无需手动跑安装命令。

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=zh#capabilities"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/topology-zh-dark.webp" />
    <img src="assets/topology-zh-light.webp" width="100%" alt="Crossnode 三种跨节点拓扑：本机 Agent 操作远端项目、远端 Agent 反向操作本机项目、跨节点 Swarm 并行协作。" />
  </picture></a>
</p>

| 跨节点方式 | Agent 运行位置 | 文件与命令执行位置 | 典型场景 |
| :--- | :--- | :--- | :--- |
| **本机 → 远端** | 本机电脑（`win-local`） | 远端 SSH 主机（`linux-us`） | 代码、Linux 依赖、GPU 与开发服务留在服务器，端口自动转发回本机任务浏览器预览 |
| **远端 → 本机** | 远端 SSH 主机（`linux-us`） | 本机电脑（`win-local`） | 直接调用已登录在远端服务器上的 Claude / Codex，通过 Crossnode MCP 反向编辑你本机项目 |
| **跨节点 Swarm** | 本机 + 多台远端 SSH 主机混编 | 共享目录或独立 Git Worktree | 多台机器上的异构 Agent 围绕同一仓库分工开发、跑测并统一审阅合入 |

<details>
<summary><strong>SSH 终端与自动端口转发到本机任务浏览器</strong></summary>

[打开 SSH 终端演示](https://attack030130.github.io/CrossNode/?lang=zh&scene=ssh#tour)，点击远端输出里的 `http://localhost:5173/`，Crossnode 自动建立端口转发并在本机任务浏览器打开实时预览（`linux-us:5173 → 本机任务浏览器`）。

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=zh&amp;scene=ssh#tour"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/tunnel-zh-dark.webp" />
    <img src="assets/tunnel-zh-light.webp" width="100%" alt="从 linux-us:5173 通过 SSH 端口转发到本机任务浏览器的富士山实时预览画面。" />
  </picture></a>
</p>

</details>

## 看清每一行改动，一键安全回滚

每一次文件写入都附带操作编号（operation ID），执行回滚前会先校验文件哈希，避免误覆盖你之后手动修改的内容。[在线体验交互式 diff 与撤销 ↗](https://attack030130.github.io/CrossNode/?lang=zh#safety)

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=zh#safety"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/undo-zh-dark.webp" />
    <img src="assets/undo-zh-light.webp" width="100%" alt="审阅 src/useSunset.ts 的修改差异，应用后可通过带哈希校验的 changes_restore 一键恢复。" />
  </picture></a>
</p>

## 成员档案卡与 Agent 接入

点击下方任意卡片即可进入[交互式 3D 卡册](https://attack030130.github.io/CrossNode/?lang=zh#cards)翻看背面档案——角色立绘会随任务阶段实时切换动作，也支持导入自定义动画包。

> **说明**：目前 6 位成员已有原创动态档案卡与角色状态动画；**ZCode** 与 **Pi** 的角色状态暂未制作完成，当前先使用原生品牌标识。

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=zh#card-claude"><img width="32%" src="assets/card-claude.webp" alt="Claude · 银杏" /></a>
  <a href="https://attack030130.github.io/CrossNode/?lang=zh#card-codex"><img width="32%" src="assets/card-codex.webp" alt="Codex · 星盘" /></a>
  <a href="https://attack030130.github.io/CrossNode/?lang=zh#card-deepseek"><img width="32%" src="assets/card-deepseek.webp" alt="DeepSeek · 声呐" /></a><br />
  <a href="https://attack030130.github.io/CrossNode/?lang=zh#card-antigravity"><img width="32%" src="assets/card-antigravity.webp" alt="Antigravity · 元素" /></a>
  <a href="https://attack030130.github.io/CrossNode/?lang=zh#card-minimax"><img width="32%" src="assets/card-minimax.webp" alt="MiniMax · 声纹" /></a>
  <a href="https://attack030130.github.io/CrossNode/?lang=zh#card-grok"><img width="32%" src="assets/card-grok.webp" alt="Grok · 轨道" /></a>
</p>

<details>
<summary><strong>对比八种 Agent 的接入方式和能力</strong></summary>

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=zh#cards"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/members-dark.webp" />
    <img src="assets/members-light.webp" width="100%" alt="六位成员原创动态立绘与 ZCode、Pi 品牌标识展示。" />
  </picture></a>
</p>

| Agent | 原生适配器 | 角色状态 | 核心能力 |
| :--- | :--- | :---: | :--- |
| **Claude Code** | `claude` · Native CLI / SDK | 原创动态卡 | 原生权限模式、推理强度与输出风格控制、会话分叉与中断恢复 |
| **Codex** | `codex` · App Server | 原创动态卡 | 多档推理深度、并行只读任务、实时额度监控 |
| **DeepSeek Harness** | `dsh` · Harness CLI | 原创动态卡 | Off / Low / High / Max 四档思考强度、完整 MCP 与浏览器工作区恢复 |
| **Antigravity** | `antigravity` · ACP Bridge | 原创动态卡 | 模型目录与额度同步、原生多模态插话（`image` / `audio` / `embeddedContext`）与子代理兼容 |
| **MiniMax Code** | `minimax` · ACP (`mcode`) | 原创动态卡 | 原生插话与 `/compact`、声纹签名账号卡、`~/.minimax` Skill/MCP 导入 |
| **Grok** | `grok` · ACP | 原创动态卡 | 读取模型与账号、调节推理强度、查看额度和压缩会话 |
| **ZCode** | `zcode` · App Server | 原生标识 *（待补）* | 支持 BigModel 与 Z.AI Coding Plan、自带 API Key、切换模型与思考强度 |
| **Pi** | `pi` · Native CLI | 原生标识 *（待补）* | 原生会话执行、模型目录发现、上下文与面板数据接入 |

</details>

<details>
<summary><strong>工作台偏好、记忆与工具</strong></summary>

- **界面**可切换暖纸和黑曜石主题，以及简体中文、繁體中文和英文。在「设置 → 偏好设置」里可分别预览回复正文、界面与代码字体。
- **记忆**可按项目、档案和全局范围保存，支持查看历史版本。历史搜索可以找回对话和 Swarm 决策。
- **工具**可按项目启用 Skills 和 MCP 服务。任务浏览器支持元素拾取、ARIA 快照和批量操作。终端在 Windows 上使用 ConPTY，在 macOS 和 Linux 上使用 POSIX PTY。
- **文件**在对话旁边打开，PDF、DOCX、SVG、图片、音频和视频都能直接在侧栏预览。

</details>

## 插件

Crossnode 缺的功能可以自己加：整页、会话面板、输入框按钮、`/` 命令、样式，或者在一轮回复结束时触发的后台任务。插件就是一个文件夹，里面有 `plugin.json` 和几行 JavaScript。在**设置 → 插件**里填 Git 地址、GitHub 的 `owner/repo` 或本机文件夹路径就能安装，改完代码在同一处重新加载。[看一个小例子 ↗](https://attack030130.github.io/CrossNode/?lang=zh#plugins)，或阅读[插件文档](PLUGINS.md)。

> **注意**：插件没有沙箱，权限和 Crossnode 本身相同，请只安装你信得过的。

## 快速开始

| 平台 | 安装方式 |
| --- | --- |
| **Windows x64** | 到 [Releases](https://github.com/ATtacK030130/CrossNode/releases/latest) 下载最新安装包。从源码版切换过来时，请先阅读[数据迁移和更新说明](APP_UPDATES.md)。 |
| **macOS 13.5+ 预览版** | 在 [Releases](https://github.com/ATtacK030130/CrossNode/releases/latest) 中，Apple Silicon 选 `arm64.app.zip`，Intel 选 `x64.app.zip`。预览版使用 ad-hoc 签名，尚未公证，首次运行请看 [macOS 指南](MACOS.md)。 |
| **Linux 预览版** | 目前没有现成安装包，Arch Linux 和 Debian/Ubuntu 可按 [Linux 指南](LINUX.md)从源码构建。 |

<details>
<summary><strong>在 Windows 从源码构建</strong></summary>

```powershell
git clone https://github.com/ATtacK030130/CrossNode.git
cd CrossNode
npm ci --ignore-scripts
npm run check
npm run build:native
npm run build:remote
npm run build:workbench
npm run build:desktop
.\Start-Crossnode.vbs
```

**环境要求**

| 依赖 | 用途 |
| :--- | :--- |
| **Windows**、Git、**Node.js 24.x**（`>=24 <25`）与 npm | 源码拉取与应用运行时 |
| **Rust MSVC 工具链**与 Cargo（Rust edition 2024） | 原生辅助程序与 Tauri 2 桌面壳 |
| **Visual Studio Build Tools**（Desktop C++ &amp; Windows SDK） | Windows 原生编译 |
| **Microsoft Edge WebView2 Runtime** 与 **Microsoft Edge** | 桌面壳、实时任务浏览器与浏览器测试 |
| OpenSSH（可选） | SSH 远端执行节点 |
| FFmpeg + FFprobe（可选） | 本地媒体处理与自定义角色动画包 |

**在浏览器中打开工作台**

```powershell
npm run workbench
```

`npm run workbench` 会在 `127.0.0.1` 启动本地工作台并打开默认浏览器。

</details>

## 配置第一个项目

1. **打开项目。** 选择本地文件夹或添加 SSH 节点，核对主机指纹后选择远端工作目录。
2. **连接 Agent。** 在实际运行 Agent 的机器上配好对应 CLI 和账号，然后在 Crossnode 中选择模型。
3. **开始对话。** 选好权限模式，试试问一句“这个项目如何在本地预览？”，在同一窗口查看回复、文件差异与终端输出。

<details>
<summary><strong>Agent CLI、SSH 代理与数据存储</strong></summary>

支持的 CLI 命令有 `claude`、`codex`、`dsh`、`agy`、`mcode`、`grok`、`zcode` 和 `pi`。

**可选 SSH HTTP 代理路由** — 如需通过代理连接指定 SSH 主机，可在 `.crossnode/ssh-http-proxies.json` 中配置 `"host:port"` 映射（如 `{"203.0.113.20:22":"http://127.0.0.1:8080"}`）。未列出的目标默认直连。已映射的目标保留原始主机指纹，只通过配置的代理连接。

- **本地应用数据** 在 Windows 上保存在 `%LOCALAPPDATA%/CrossnodeWorkstation/`，macOS 上保存在 `~/Library/Application Support/CrossnodeWorkstation/`。Windows 安装版使用 `installed/stable/`，源码版使用 `workbenches/<key>/`。请单独备份对话和设置，不要把它们提交到 Git。
- **命令**支持按项目配置操作系统命令沙箱（`host_contained`、`workspace_sandbox`、`strict_offline`），项目显式设置优先于默认策略。默认情况下，Linux/macOS 的 `ask`/`auto` 使用 `workspace_sandbox`，Windows 的 `ask`/`auto` 及全平台 `full_access`（含完全访问的 Swarm 成员）默认不使用系统沙箱（`host_contained`）。`host_contained` 仅管理进程树并去掉多余的系统特权，不隔离文件与网络，命令可写入当前账户有权限的任意位置；文件工具（`changes_apply`）在 `ask`/`auto` 下修改工作区外文件仍需确认。
- **模型服务商**可能会收到文件片段、工具输出和对话内容。接入私有项目前请先确认服务商的数据政策。

</details>

## 开发与验证

```powershell
npm run check
npm test
```

<details>
<summary><strong>构建命令、仓库结构和源码打包</strong></summary>

### 常用命令

| 命令 | 作用 |
| :--- | :--- |
| `npm run build:native` | 构建平台原生执行、文件选择器与 ConPTY/POSIX 终端 helper |
| `npm run build:remote` | 构建 MCP 桥接与远端 Agent runner（`dist/remote/*.mjs`） |
| `npm run build:workbench` | 构建 React 前端（`dist/workbench/`） |
| `npm run build:desktop` | 构建桌面 Host（`dist/native/workbench-host.mjs`）与 Tauri 2 桌面壳 |
| `npm run doctor` | 检查本机运行时与工具链就绪状态 |
| `npm run smoke:desktop` | 在 Windows 或 macOS 上执行隔离桌面冒烟验证 |
| `npm run build:macos` | 为当前 Mac 架构构建实验性 ad-hoc 签名 `.app.zip` |
| `npm run contracts` | 重新生成工具与 API 契约产物 |

> 修改工作台前端后请执行 `build:workbench`。修改后端或宿主代码后，请执行 `build:desktop`，按需运行 `build:native` 和 `build:remote`，再重启桌面端。

### 仓库目录

```text
packages/contracts/     工具与 API 契约定义
packages/p0-host/       本地文件/命令执行与 SQLite 操作账本
packages/coordinator/   项目、SSH 节点、档案、会话、持久记忆与任务浏览器
packages/swarm/         多 Agent Swarm 讨论板、Worktree 调度与证据审查
packages/squads/        常驻 Squad 编队与主管调度工作流
packages/extensions/    作用域 Skills 与第三方 MCP 服务管理
packages/mcp-bridge/    MCP 到宿主机的桥接层
packages/agent-host/    各厂商 Agent runner 与协议适配
packages/workbench/     React 19 桌面前端
native/                 Rust 原生辅助程序与 Tauri 2 桌面壳
scripts/                构建、打包与验收脚本
tests/                  单元测试、集成测试与真实浏览器测试
```

### 纯净源码导出与高级连接

运行 `npm run package:source -- --output <新目录>`（Windows 可加 `--zip`）可按白名单导出带 `SHA-256` 清单且经敏感信息扫描的纯净源码副本。

高级 `frontend:connect` CLI 需显式指定 SSH 目标参数（`--host`、`--user`、`--remote-root`、`--remote-claude`），附加 `--plan` 可在不建立连接的情况下预览计划。

</details>

---

## 开源协议

Crossnode 源代码及其内置的原创角色插画、状态动画与人物档案卡素材均基于 [MIT 协议](../LICENSE) 开源。

第三方依赖沿用其原有开源协议，详见 [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)。文中提及的产品与公司名称仅用于标示集成能力，不代表官方背书。

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=zh"><img src="assets/logo.svg" width="36" height="36" alt="Crossnode" /></a><br />
  <a href="https://attack030130.github.io/CrossNode/?lang=zh">访问官网</a> · <a href="https://attack030130.github.io/CrossNode/?lang=zh#faq">常见问题</a> · <a href="https://github.com/ATtacK030130/CrossNode/releases/latest">下载最新版</a>
</p>
