<p align="center">
  <a href="https://attack030130.github.io/CrossNode/"><img src="assets/readme-hero.svg" width="100%" alt="Crossnode 官网 · 六张成员档案卡依次展开" /></a>
</p>

<p align="center">
  <strong>本机与远端 Agent 的编程工作台</strong><br />
  <sub>Claude&nbsp;Code · Codex · DeepSeek&nbsp;Harness · Antigravity · MiniMax&nbsp;Code · Grok · ZCode</sub>
</p>

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/#tour"><img src="assets/demo-zh.svg" width="118" height="42" alt="体验工作台，打开 42 秒交互演示" /></a>&nbsp;
  <a href="https://github.com/ATtacK030130/CrossNode/releases/latest"><img src="assets/download-zh.svg" width="108" height="42" alt="下载 Crossnode 最新版" /></a>
</p>

<div align="center">

[**English**](../README.md) · [官网](https://attack030130.github.io/CrossNode/) · [快速开始](#快速开始) · [档案卡](https://attack030130.github.io/CrossNode/#cards)

</div>

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/#tour"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/tour-zh-dark.webp" />
    <img src="assets/tour-zh-light.webp" width="100%" alt="在预览中选中富士山插画，让 Claude 加上湖面倒影，再切换到夜景。点击进入工作台演示。" />
  </picture></a>
</p>

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/#tour"><strong>打开 42 秒交互演示 ↗</strong></a><br />
  <sub>在浏览器里试用示例项目，无需安装或登录。</sub>
</p>

## 一起做一页旅行手记

用任务浏览器选中富士山，插画的引用就会出现在输入框里。给 Claude 补一句「让船动起来」，再在另一个窗格里请 Codex 保存读者的日夜主题偏好。

[打开 Swarm 讨论板](https://attack030130.github.io/CrossNode/?scene=swarm#tour)，点一位成员就能看到它的分支和测试结果。Codex 在 `wt/sunset` 做主题，DeepSeek 在 `wt/layout` 检查窄屏布局。两边共 21 项测试通过后，Claude 把两个分支交给你审阅。

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?scene=swarm#tour"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/swarm-zh-dark.webp" />
    <img src="assets/swarm-zh-light.webp" width="100%" alt="Codex 完成 12 项主题测试，DeepSeek 完成 9 项布局检查，Claude 汇总两个分支。" />
  </picture></a>
</p>

<details>
<summary><strong>在分屏里查看上下文、修改排队消息</strong></summary>

[打开示例分屏](https://attack030130.github.io/CrossNode/?scene=split#tour)，对照 Claude 的封面改动与 Codex 的主题测试。工作台最多可以同时显示四个对话窗格。

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?scene=split#tour"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/split-zh-dark.webp" />
    <img src="assets/split-zh-light.webp" width="100%" alt="左侧 Claude 画封面，右侧 Codex 保存主题选择。展开底栏可查看上下文占用、缓存命中率和输出速度。" />
  </picture></a>
</p>

| 想做什么 | 操作 |
| --- | --- |
| 让 Claude 先画完，再补一条夜景测试 | 输入要求后按 **Enter** 排队。输入框为空时，按 **↑** 编辑最近一条待发消息。 |
| 让 Claude 现在就加上倒影 | 按 **Alt+Enter** 插话。当前任务无法接收时，补充要求会排到队首。 |
| 查看上下文占用 | 看底栏圆环，点开查看缓存命中率、输出速度和可用额度。输入 `/context` 查看消息、工具和记忆各占多少空间。 |
| 引用项目素材 | 点输入框旁的「＋」选择文件夹。在 Windows 桌面版中也可把文件夹拖进对话。 |

</details>

## 认识你的搭档

点一张卡，直接打开这位成员的档案。在[官网卡册](https://attack030130.github.io/CrossNode/#cards)上下滚动可以换人，点卡面翻到背面，放大后也能用 **←** 和 **→** 浏览。

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/#card-claude"><img width="32%" src="assets/card-claude.webp" alt="Claude · 银杏" /></a>
  <a href="https://attack030130.github.io/CrossNode/#card-codex"><img width="32%" src="assets/card-codex.webp" alt="Codex · 星盘" /></a>
  <a href="https://attack030130.github.io/CrossNode/#card-deepseek"><img width="32%" src="assets/card-deepseek.webp" alt="DeepSeek · 声呐" /></a><br />
  <a href="https://attack030130.github.io/CrossNode/#card-antigravity"><img width="32%" src="assets/card-antigravity.webp" alt="Antigravity · 元素" /></a>
  <a href="https://attack030130.github.io/CrossNode/#card-minimax"><img width="32%" src="assets/card-minimax.webp" alt="MiniMax · 声纹" /></a>
  <a href="https://attack030130.github.io/CrossNode/#card-grok"><img width="32%" src="assets/card-grok.webp" alt="Grok · 轨道" /></a>
</p>

试试 [Antigravity 的元素卡](https://attack030130.github.io/CrossNode/#card-antigravity)。把卡下方的氖换成碳，编号和徽章会跟着变。翻到背面，还能在元素周期表里找到它。

<details>
<summary><strong>对比七种 Agent 的接入方式和能力</strong></summary>

Crossnode 支持七种编程 Agent，六位有专属档案卡，ZCode 使用品牌标志。工作台会根据任务状态播放角色动作，也支持导入自定义动画包。各家的 CLI 和账号需单独配置。

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/#cards"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/members-dark.webp" />
    <img src="assets/members-light.webp" width="100%" alt="六位成员从敲键盘切换到庆祝动作，ZCode 显示品牌标志。" />
  </picture></a>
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

</details>

## 在远端运行，在本机预览

[打开 SSH 终端示例](https://attack030130.github.io/CrossNode/?scene=ssh#tour)，点输出里的 `http://localhost:5173/`。工作台会转发远端端口，右侧任务浏览器随即打开旅行手记。代码、依赖和开发服务都可以留在服务器上。

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?scene=ssh#tour"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/tunnel-zh-dark.webp" />
    <img src="assets/tunnel-zh-light.webp" width="100%" alt="点击 SSH 终端里的开发服务地址，在任务浏览器里查看转发后的富士山旅行手记。" />
  </picture></a>
</p>

本机 Agent 可以通过 MCP 操作远端项目。多人并行时，可以共享目录，也可以给成员分配独立的 Git 工作树。[对比本机、SSH 与 Swarm 的工作方式](https://attack030130.github.io/CrossNode/#compare)。

## 改一次日落时间，再撤销

[试着改一行代码](https://attack030130.github.io/CrossNode/#safety)，让手记从 18:00 开始显示夜景。先看差异，再应用改动，然后撤销。网页演示只操作示例数据。

在桌面工作台中，可以按操作编号追溯文件改动。撤销前，Crossnode 会核对文件哈希，保护你之后手动编辑的内容。

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/#safety"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/undo-zh-dark.webp" />
    <img src="assets/undo-zh-light.webp" width="100%" alt="应用 src/useSunset.ts 的一行修改，画面变成月夜。撤销后恢复日落。" />
  </picture></a>
</p>

<details>
<summary><strong>工作台偏好、记忆与工具</strong></summary>

- **界面**可切换暖纸和黑曜石主题，以及简体中文、繁體中文和英文。在「设置 → 偏好设置」里可分别预览回复正文、界面与代码字体。
- **记忆**可按项目、档案和全局范围保存，支持查看历史版本。历史搜索可以找回对话和 Swarm 决策。
- **工具**可按项目启用 Skills 和 MCP 服务。任务浏览器支持元素拾取、ARIA 快照和批量操作。终端在 Windows 上使用 ConPTY，在 macOS 上使用 POSIX PTY。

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
