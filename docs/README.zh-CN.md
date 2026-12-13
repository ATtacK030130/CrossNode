<p align="center">
  <a href="https://attack030130.github.io/CrossNode/"><img src="assets/readme-hero.svg" width="100%" alt="Crossnode 官网 · 六张成员档案卡依次展开" /></a>
</p>

<p align="center">
  <strong>本机与远端的编程 Agent，共用一张工作台。</strong><br />
  <sub>Claude&nbsp;Code · Codex · DeepSeek&nbsp;Harness · Antigravity · MiniMax&nbsp;Code · Grok · ZCode</sub>
</p>

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/#tour"><img src="assets/demo-zh.svg" width="136" height="42" alt="体验工作台，打开 42 秒交互演示" /></a>&nbsp;&nbsp;
  <a href="https://github.com/ATtacK030130/CrossNode/releases/latest"><img src="assets/download-zh.svg" width="128" height="42" alt="下载 Crossnode 最新版" /></a>
</p>

<div align="center">

[**English**](../README.md) · [官网](https://attack030130.github.io/CrossNode/) · [快速开始](#快速开始) · [成员档案](https://attack030130.github.io/CrossNode/#cards) · [开发与验证](#开发与验证)

</div>

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/#tour"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/tour-zh-dark.webp" />
    <img src="assets/tour-zh-light.webp" width="100%" alt="在预览中选中富士山插画，让 Claude 加上湖面倒影，再切换到夜景。点击进入工作台演示。" />
  </picture></a>
</p>

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/#tour"><strong>打开 42 秒交互演示 ↗</strong></a><br />
  <sub>试着点选富士山插画，给 Claude 补一句「让船动起来」。演示使用示例项目，无需安装或登录。</sub>
</p>

## 在工作台里改一页旅行手记

**指给 Agent 看要改哪里。** 用任务浏览器拾取插画，输入框就会带上对应的页面引用。Agent 还在工作时，按 **Alt+Enter** 补充眼下的要求，按 **Enter** 把下一件事排进队列。

**分头完成同一个任务。** 在分屏里让 Codex 记住日夜主题，请 DeepSeek 检查手机布局。桌面端最多同时显示四个对话窗格。切到 Swarm，可以在独立的 Git 工作树里分配任务，通过讨论板交接，逐个查看修改和测试结果。

**预览远端运行的页面。** 从 SSH 终端打开开发服务的本地地址，工作台会转发端口。把预览和文件差异并排检查，想退回上一步时，可以先[体验一次改动回滚](https://attack030130.github.io/CrossNode/#safety)。

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/#tour"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/swarm-relay-dark.webp" />
    <img src="assets/swarm-relay-light.webp" width="100%" alt="Swarm 工作区的概览、讨论板、成员工作树和协作图" />
  </picture></a>
</p>

<details>
<summary><strong>排队、插话和上下文用量 · 桌面录屏与快捷键</strong></summary>

给阅读应用加离线模式时，你想起还要补一个断网测试。按 **Enter** 把新要求排到下一轮，输入框为空时按 **↑** 修改最近一条待发消息。想让 Agent 优先看到补充信息，按 **Alt+Enter**。当前轮次无法接收时，消息会排到队首。

![Crossnode 实机录屏，展开缓存命中率、查看右侧上下文分类，再编辑队列里的一条测试要求](assets/v030-queue-zh.webp)

<sub>在 Windows 上运行 v0.3.0 工作台录制。对话、模型回复和用量读数使用演示数据，快捷键与队列操作由工作台实际执行。</sub>

| 在哪里 | 可以做什么 |
| --- | --- |
| 右侧「概览」 | 输入 `/context` 查看消息、工具和记忆各占多少空间。支持 `/compact` 的会话可在这里压缩上下文。 |
| 底栏用量面板 | 圆环显示上下文占用，展开查看缓存命中率、输出速度与可用额度。 |
| Swarm 成员 | 打开成员对话发送文字、图片和文件。右键头像查看状态，失败时可以单独重试。 |
| 主输入框 | 在本机项目中点「＋」引用文件夹路径。Windows 桌面版也可以直接拖入文件夹。 |
| 设置 → 偏好设置 | 分别选择并预览回复正文、界面和代码字体。 |

打开历史会话时，工作台会提前准备符合条件的原生会话。「启动耗时」按阶段展示提交、接收和开工信息。Codex 档案可按节点检测连接，DeepSeek Harness 可选原生配置目录或 provider JSON 文件。

</details>

## 认识你的搭档

[翻开六套成员档案卡](https://attack030130.github.io/CrossNode/#cards)，从 Claude 的银杏一路滚动到 Grok 的轨道。停在喜欢的卡面上，移动指针看光泽，点一下翻到背面。回到工作台，角色会跟着思考、编辑、测试和完成状态切换动作。

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/#cards"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/member-cards-dark.webp" />
    <img src="assets/member-cards-light.webp" width="100%" alt="Claude 银杏、Codex 星盘、DeepSeek 声呐和 Antigravity 元素四张卡的工作台实录，点击浏览全部六套" />
  </picture></a>
</p>

Crossnode 支持七种编程 Agent，其中六位有专属档案卡。各家的 CLI、账号和模型订阅需要单独配置。

<details>
<summary><strong>查看七种 Agent 的接入方式与能力</strong></summary>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/agents-live-dark.webp" />
    <img src="assets/agents-live-light.webp" width="100%" alt="四位成员的工作状态动画" />
  </picture>
</p>

| Agent | 原生适配器 | 核心能力 |
| :--- | :--- | :--- |
| **Claude Code** | `claude` · Native CLI / SDK | 原生权限模式、推理强度与输出风格控制、会话分叉与中断恢复 |
| **Codex** | `codex` · App Server | 多档推理深度、并行只读任务、实时额度监控 |
| **DeepSeek Harness** | `dsh` · Harness CLI | Off / Low / High / Max 四档思考强度、完整 MCP 与浏览器工作区恢复 |
| **Antigravity** | `antigravity` · ACP Bridge | 模型目录与额度同步、原生引导控制与子代理兼容 |
| **MiniMax Code** | `minimax` · ACP (`mcode`) | 原生插话与 `/compact`、声纹签名账号卡、`~/.minimax` Skill/MCP 导入 |
| **Grok** | `grok` · ACP | 读取模型与账号、调节推理强度、查看额度和压缩会话 |
| **ZCode** | `zcode` · App Server | 支持 BigModel 与 Z.AI Coding Plan、自带 API Key、切换模型与思考强度 |

界面可切换简体中文、繁體中文或 English，也支持导入自定义角色动画包。

</details>

## 本机与 SSH 远端

[查看执行节点](https://attack030130.github.io/CrossNode/#capabilities)。Agent 可以在一台机器上运行，把文件读写和测试交给另一台。Crossnode 通过同一个 MCP 桥接层连接工作区，记录命令输出和改动。撤销改动时，Crossnode 会先核对文件哈希，再恢复对应文件。

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/#capabilities"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/nodes-topology-dark.svg" />
    <img src="assets/nodes-topology-light.svg" width="100%" alt="桌面工作台通过 MCP 连接本机与 SSH 执行节点" />
  </picture></a>
</p>

<details>
<summary><strong>查看桌面工作台的文件差异、浏览器和终端</strong></summary>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/hero-dark.webp" />
    <img src="assets/hero-light.webp" width="100%" alt="桌面工作台在文件差异、实时浏览器和原生终端之间切换" />
  </picture>
</p>

录屏使用示例项目。Windows 终端使用 ConPTY，macOS 使用 POSIX PTY。任务浏览器支持 1–3 倍清晰度、元素拾取、ARIA 快照和 `browser_batch`。可按项目启用 Skills 和 MCP 服务，按项目、档案或全局范围保存记忆，也可以搜索历史对话与 Swarm 决策。

</details>

<details>
<summary><strong>对照暖纸与黑曜石两套桌面主题</strong></summary>

<img src="assets/themes-and-tools.webp" width="100%" alt="暖纸与黑曜石两套工作台主题对照" />

| 界面层级 | 浅色 · Warm Ivory | 深色 · Obsidian | 状态语义色 |
| :--- | :--- | :--- | :--- |
| 画布 / 卡片纸面 | `#f0eee6` · `#faf9f5` | `#0a0a0a` · `#111111` | 活跃 / 焦点：`#c96442` / `#d97757`（柿红 Persimmon） |
| 次级面板 / 分割线 | `#f5f3ec` · `#e2dfd5` | `#171717` · `#232323` | 健康 / 完成：`#2f8a57` / `#4bb678`（苔绿 Moss） |
| 主墨 / 弱化文字 | `#141413` · `#696862` | `#ededed` · `#8c8c88` | 审查 / 等待：`#7c5cc4` · `#c98a1c`（梅紫 / 藏红花） |

</details>

## 快速开始

| 平台 | 安装方式 |
| --- | --- |
| **Windows x64** | 到 [Releases](https://github.com/ATtacK030130/CrossNode/releases/latest) 下载最新安装包。从源码版切换过来时，请先阅读[数据迁移和更新说明](APP_UPDATES.md)。 |
| **macOS 13.5+ 预览版** | 在 [Releases](https://github.com/ATtacK030130/CrossNode/releases/latest) 中，Apple Silicon 选 `arm64.app.zip`，Intel 选 `x64.app.zip`。预览版使用 ad-hoc 签名，尚未公证，首次运行请看 [macOS 指南](MACOS.md)。 |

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

**环境依赖**

| 依赖项 | 用途 |
| :--- | :--- |
| **Windows**、Git、**Node.js 24.x**（`>=24 <25`）与 npm | 源码拉取与应用运行时 |
| **Rust MSVC 工具链** 与 Cargo（Rust edition 2024） | 原生辅助程序与 Tauri 2 桌面壳 |
| **Visual Studio Build Tools**（使用 C++ 的桌面开发 + Windows SDK） | Windows 原生编译 |
| **Microsoft Edge WebView2 Runtime** 与 **Microsoft Edge** | 桌面宿主、实时任务浏览器与浏览器测试 |
| OpenSSH（可选） | 连接 SSH 远端执行节点 |
| FFmpeg + FFprobe（可选） | 本地媒体处理与自定义角色动画包 |

**在系统浏览器里打开工作台**

```powershell
npm run workbench
```

`npm run workbench` 会在 `127.0.0.1` 启动本地工作台并自动打开默认浏览器。

</details>

## 配置你的第一个项目

1. **打开项目。** 选择本机目录，或在「执行节点」添加 SSH 主机，核对指纹后选择远端目录。
2. **连接一位成员。** 在运行 Agent 的机器上配置对应的 CLI 和账号，回到工作台选择模型。
3. **开始对话。** 选择权限模式，试着发一句「我该怎么在本地预览这个项目？」。在同一个窗口里查看回复、文件改动和终端输出。

<details>
<summary><strong>CLI、SSH 代理和数据存储位置</strong></summary>

支持的命令有 `claude`、`codex`、`dsh`、`agy`、`mcode`、 `grok` 和 `zcode`。

**可选 SSH HTTP 代理路由** — 如需通过代理连接指定 SSH 主机，可在 `.crossnode/ssh-http-proxies.json` 中配置 `"host:port"` 映射（如 `{"203.0.113.20:22":"http://127.0.0.1:8080"}`）。未列出的目标默认直连。已映射的目标保留原始主机指纹，只通过配置的代理连接。

- **本地应用数据** 在 Windows 上保存在 `%LOCALAPPDATA%/CrossnodeWorkstation/`，macOS 上保存在 `~/Library/Application Support/CrossnodeWorkstation/`。Windows 安装版使用 `installed/stable/`，源码版使用 `workbenches/<key>/`。请单独备份对话和设置，不要把它们提交到 Git。
- **命令**使用当前操作系统账户的权限运行。权限设置与项目路径检查不提供操作系统级沙箱隔离。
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
  <a href="https://attack030130.github.io/CrossNode/"><img src="assets/logo.svg" width="36" height="36" alt="Crossnode" /></a><br />
  <a href="https://attack030130.github.io/CrossNode/">访问官网</a> · <a href="https://attack030130.github.io/CrossNode/#faq">常见问题</a> · <a href="https://github.com/ATtacK030130/CrossNode/releases/latest">下载最新版</a>
</p>
