# Crossnode 插件市场 / Plugin Marketplace

本目录是 Crossnode 的官方与社区插件分区，直接位于主仓库 [`ATtacK030130/CrossNode`](https://github.com/ATtacK030130/CrossNode) 下。

- **不会随安装包下载**：Windows / macOS 安装包和 Release 源码归档均不包含本目录，用户只在 Crossnode 里按需浏览和安装单个插件。
- **在 Crossnode 中直接浏览**：打开 Crossnode「设置 → 插件 → 插件市场」，可直接浏览封面大图、阅读 `PREVIEW.md` 详情并一键安装或更新。
- **单目录安装**：也可以在「设置 → 插件 → 已安装」里手动粘贴任意插件路径，例如 `ATtacK030130/CrossNode/plugins/<插件id>`，或直接粘贴浏览器中的 GitHub 文件夹链接。

> 安全提示：Crossnode 插件直接运行在本地界面与后台进程中，没有沙箱和权限分级。安装第三方插件前请先查看其源码，只安装你信任的插件。

---

## 已收录插件

<!-- PLUGINS_TABLE_START -->
| 插件 | 版本 | 简介 | 作者 | 安装地址 |
| --- | --- | --- | --- | --- |
| [CrossNode Artifact](./crossnode-artifact/PREVIEW.md) | `0.1.0` | 把对话中的文档、流程图和交互测算器保存为项目文件，在对应段落就地预览，或打开侧栏对照查看。 | CrossNode Artifact Team | `ATtacK030130/CrossNode/plugins/crossnode-artifact` |
| [外部接管](./operator/PREVIEW.md) | `1.1.1` | 让本机的 Grok Bot 等智能体通过 MCP 或命令行操作 Crossnode，有事用 Webhook 通知它们。只监听 127.0.0.1，一个开关随时暂停。 | ATtacK030130 | `ATtacK030130/CrossNode/plugins/operator` |
| [Agent 额度](./quota/PREVIEW.md) | `2.0.0` | 点顶栏左侧的图标，用表盘查看所有已接入 Agent 的额度：用了多少、是不是用得太快、什么时候重置。包括远端节点上的。 | ATtacK030130 | `ATtacK030130/CrossNode/plugins/quota` |
<!-- PLUGINS_TABLE_END -->

---

## 如何通过 PR 分享你的插件

### 1. 目录结构

每个插件放在 `plugins/<plugin-id>/` 下，文件夹名必须与 `plugin.json` 中的 `id` 一致：

```text
plugins/<plugin-id>/
  plugin.json       必需，插件清单与市场卡片信息
  PREVIEW.md        必需，Crossnode 市场详情页展示的专门介绍（面向用户）
  preview/          推荐，存放封面图与功能截图（支持 png / jpg / webp / gif / svg）
    cover.png       卡片封面大图（建议 16:9，如 1280×720）
  README.md         可选，面向开发者的说明
  client.js         可选，界面脚本（ES 模块）
  client.css        可选，界面样式
  host.mjs          可选，后台脚本（Node 24，ES 模块）
```

### 2. `plugin.json` 规范

```json
{
  "id": "my-plugin",
  "name": "我的插件",
  "version": "1.0.0",
  "description": "一句话说明这个插件做什么，会显示在市场卡片上。",
  "author": "your-github-handle",
  "homepage": "https://github.com/ATtacK030130/CrossNode/tree/main/plugins/my-plugin",
  "icon": "✨",
  "cover": "preview/cover.png",
  "screenshots": [
    "preview/cover.png",
    "preview/detail.png"
  ],
  "tags": ["效率", "顶栏"],
  "preview": "PREVIEW.md",
  "min_crossnode": "0.6.1"
}
```

字段说明：
- **市场必填**：`id`（小写字母、数字、`-`、`_`，最长 64 字符）、`name`、`version`、`description`
- **市场展示（推荐）**：
  - `cover`：卡片列表展示的封面大图相对路径（未填时自动取 `screenshots[0]`）
  - `screenshots`：详情页轮播展示的预览图列表（相对路径）
  - `icon`：图标，可填 emoji、Crossnode 图标名，或插件目录内的相对图片路径（如 `preview/icon.png`）
  - `tags`：最多 8 个简短关键词，用于市场搜索与筛选
  - `preview`：专门介绍文件名，默认为 `PREVIEW.md`
  - `min_crossnode`：最低适配的 Crossnode 版本（可选）
- **插件入口**：默认读取根目录的 `client.js`、`client.css`、`host.mjs`，若路径不同可通过 `client`、`style`、`host` 指定。Crossnode 不替插件运行 `npm install`，请将需要的依赖提前打包。

### 3. 专门介绍文件 `PREVIEW.md` 规范

`PREVIEW.md` 是 Crossnode 在插件市场详情页里直接渲染给用户看的产品介绍（与面向开发者的 `README.md` 分开）。支持标准 Markdown 以及相对路径图片（如 `![效果截图](preview/detail.png)`，Crossnode 会自动通过同源代理安全展示）。

推荐模板：

```markdown
# 插件名称

用一两句话说清它解决什么问题，以及装完后入口在哪里（例如顶栏、左侧栏、右侧面板或 `/` 命令）。

## 核心功能

- 功能点一
- 功能点二

## 使用方式

1. 安装并启用插件。
2. 点击 xxx 打开界面。

![主界面效果](preview/cover.png)

## 说明与限制

- 数据来源、依赖条件或注意事项（如有）。
```

### 4. 提交 PR 检查清单

1. Fork [`ATtacK030130/CrossNode`](https://github.com/ATtacK030130/CrossNode)，新建分支。
2. 只新增/修改你自己的 `plugins/<plugin-id>/` 目录。
3. 运行 `npm run plugins:index` 自动更新 `plugins/index.json` 和本页的插件目录表。
4. 运行 `npm run plugins:check` 确认校验通过。
5. 提交 PR（使用插件 PR 模板），等待人工代码审核与合并。
